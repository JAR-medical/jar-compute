import UIKit

/// The keys and the dictation bar above them. Knows nothing about dictation itself.
final class KeyboardView: UIView {
    enum Bar: Equatable {
        case idle(String) // text on the microphone button
        case recording, processing
        case message(String, action: String?)
    }
    enum Key { case text(String), space, delete, enter, symbols, letters }

    var onKey: (Key) -> Void = { _ in }
    var onDictate: () -> Void = {}
    var onCancel: () -> Void = {}
    var onFinish: () -> Void = {}
    var onUndo: () -> Void = {}
    var onAction: () -> Void = {}
    var onStyle: (String) -> Void = { _ in }
    let letters = KeyButton(title: "ABC", small: true) // switches the keyboard, wired up by the controller

    static let styles = [("formal", "Formal"), ("casual", "Casual"), ("very_casual", "very casual"), ("excited", "Excited!")]
    private static let pages = [
        ["1234567890", "-/:;()€&@\"", ".,?!'"],
        ["[]{}#%^*+=", "_\\|~<>$£¥•", ".,?!'"],
    ]

    var bar = Bar.idle("Dictate") { didSet { if bar != oldValue { drawBar() } } }
    var style = "formal" { didSet { if style != oldValue { drawStyles() } } }
    var canUndo = false { didSet { undoButton.isHidden = !canUndo } }
    var returnTitle = "return" { didSet { enterKey.setTitle(returnTitle, for: .normal) } }

    private let styleButton = UIButton(type: .system)
    private let undoButton = UIButton(type: .system)
    private let dictateButton = UIButton(type: .custom)
    private let cancelButton = UIButton(type: .system)
    private let finishButton = UIButton(type: .system)
    private let messageLabel = UILabel()
    private let actionButton = UIButton(type: .system)
    private let time = UILabel()
    private let wave = WaveView()
    private let pill = UIView()
    private lazy var wide = pill.widthAnchor.constraint(equalTo: widthAnchor, constant: -16) // room for a message
    private let rows = UIStackView()
    private let enterKey = KeyButton(title: "return", small: true)
    private var page = 0
    private var clock: Timer?
    private var startedAt = Date()

    init() {
        super.init(frame: .zero)
        // Before the constraints: a constraint to a view that isn't in here yet ends the keyboard with an exception.
        for view in [pill, rows] { view.translatesAutoresizingMaskIntoConstraints = false; addSubview(view) }
        buildBar()
        rows.axis = .vertical
        rows.distribution = .fillEqually
        rows.spacing = 10
        NSLayoutConstraint.activate([
            rows.topAnchor.constraint(equalTo: topAnchor, constant: 58), rows.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -6),
            rows.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 4), rows.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -4),
        ])
        drawKeys()
        drawStyles()
        drawBar()
    }
    required init?(coder: NSCoder) { fatalError() }

    func push(_ level: Float) { wave.push(level) }

    // MARK: Bar

    private func buildBar() {
        pill.backgroundColor = UIColor(red: 0.05, green: 0.05, blue: 0.06, alpha: 1)
        pill.layer.cornerRadius = 22
        pill.layer.borderColor = UIColor.white.withAlphaComponent(0.18).cgColor
        pill.layer.borderWidth = 0.5

        var dictate = UIButton.Configuration.plain()
        dictate.image = UIImage(systemName: "mic.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .semibold))
        dictate.imagePadding = 8
        dictate.baseForegroundColor = .white
        dictate.contentInsets = .init(top: 0, leading: 26, bottom: 0, trailing: 28)
        dictateButton.configuration = dictate
        dictateButton.addAction(UIAction { [weak self] _ in self?.onDictate() }, for: .touchUpInside)

        round(cancelButton, "xmark", "Cancel", UIColor.white.withAlphaComponent(0.18)) { [weak self] in self?.onCancel() }
        round(finishButton, "checkmark", "Finish", UIColor(red: 0.94, green: 0.28, blue: 0.24, alpha: 1)) { [weak self] in self?.onFinish() }
        time.font = .monospacedDigitSystemFont(ofSize: 14, weight: .medium)
        time.textColor = UIColor.white.withAlphaComponent(0.75)
        messageLabel.font = .systemFont(ofSize: 14, weight: .medium)
        messageLabel.textColor = .white
        messageLabel.numberOfLines = 2
        messageLabel.adjustsFontSizeToFitWidth = true
        messageLabel.minimumScaleFactor = 0.8
        var action = UIButton.Configuration.filled()
        action.baseBackgroundColor = .white
        action.baseForegroundColor = .black
        action.cornerStyle = .capsule
        action.contentInsets = .init(top: 6, leading: 13, bottom: 6, trailing: 13)
        actionButton.configuration = action
        actionButton.setContentCompressionResistancePriority(.required, for: .horizontal)
        actionButton.setContentHuggingPriority(.required, for: .horizontal)
        actionButton.addAction(UIAction { [weak self] _ in self?.onAction() }, for: .touchUpInside)

        let content = UIStackView(arrangedSubviews: [cancelButton, dictateButton, messageLabel, wave, time, actionButton, finishButton])
        content.alignment = .center
        content.spacing = 10
        content.translatesAutoresizingMaskIntoConstraints = false
        pill.addSubview(content)

        styleButton.showsMenuAsPrimaryAction = true
        styleButton.accessibilityLabel = "Style"
        styleButton.tintColor = .label
        styleButton.titleLabel?.font = .systemFont(ofSize: 14, weight: .medium)
        undoButton.setImage(UIImage(systemName: "arrow.uturn.backward"), for: .normal)
        undoButton.tintColor = .label
        undoButton.accessibilityLabel = "Undo dictation"
        dictateButton.accessibilityIdentifier = "jar-dictate" // the keyboard of iOS has a “Dictate” key, too
        undoButton.isHidden = true
        undoButton.addAction(UIAction { [weak self] _ in self?.onUndo() }, for: .touchUpInside)
        for view in [styleButton, undoButton] { view.translatesAutoresizingMaskIntoConstraints = false; addSubview(view) }

        NSLayoutConstraint.activate([
            pill.topAnchor.constraint(equalTo: topAnchor, constant: 7), pill.heightAnchor.constraint(equalToConstant: 44),
            pill.centerXAnchor.constraint(equalTo: centerXAnchor), pill.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, constant: -16),
            content.topAnchor.constraint(equalTo: pill.topAnchor), content.bottomAnchor.constraint(equalTo: pill.bottomAnchor),
            content.leadingAnchor.constraint(equalTo: pill.leadingAnchor, constant: 5), content.trailingAnchor.constraint(equalTo: pill.trailingAnchor, constant: -5),
            dictateButton.heightAnchor.constraint(equalTo: pill.heightAnchor),
            wave.widthAnchor.constraint(equalToConstant: 92), wave.heightAnchor.constraint(equalToConstant: 28),
            styleButton.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10), styleButton.centerYAnchor.constraint(equalTo: pill.centerYAnchor),
            styleButton.heightAnchor.constraint(equalToConstant: 44),
            undoButton.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -6), undoButton.centerYAnchor.constraint(equalTo: pill.centerYAnchor),
            undoButton.widthAnchor.constraint(equalToConstant: 48), undoButton.heightAnchor.constraint(equalToConstant: 44),
        ])
    }

    private func round(_ button: UIButton, _ symbol: String, _ label: String, _ color: UIColor, _ run: @escaping () -> Void) {
        button.setImage(UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .bold)), for: .normal)
        button.tintColor = .white
        button.backgroundColor = color
        button.layer.cornerRadius = 17
        button.accessibilityLabel = label
        button.addAction(UIAction { _ in run() }, for: .touchUpInside)
        NSLayoutConstraint.activate([button.widthAnchor.constraint(equalToConstant: 34), button.heightAnchor.constraint(equalToConstant: 34)])
    }

    private func drawBar() {
        var message = false, idle = false
        switch bar {
        case .idle(let title):
            idle = true
            dictateButton.configuration?.attributedTitle = AttributedString(title, attributes: .init([.font: UIFont.systemFont(ofSize: 16, weight: .semibold)]))
        case .message(let text, let action):
            message = true
            messageLabel.text = text
            actionButton.isHidden = action == nil
            actionButton.configuration?.attributedTitle = AttributedString(action ?? "", attributes: .init([.font: UIFont.systemFont(ofSize: 14, weight: .semibold)]))
        default: break
        }
        let recording = bar == .recording, processing = bar == .processing
        dictateButton.isHidden = !idle
        messageLabel.isHidden = !message
        wide.isActive = message
        if !message { actionButton.isHidden = true }
        cancelButton.isHidden = idle
        finishButton.isHidden = !recording
        time.isHidden = !recording
        wave.isHidden = !(recording || processing)
        styleButton.isHidden = !idle
        undoButton.isHidden = !(idle && canUndo)
        rows.isUserInteractionEnabled = !recording
        rows.alpha = recording ? 0.35 : 1
        wave.mode = recording ? .voice : processing ? .waiting : .off
        clock?.invalidate()
        if recording {
            startedAt = Date()
            time.text = "0:00"
            clock = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
                guard let self else { return }
                let seconds = Int(Date().timeIntervalSince(startedAt))
                time.text = String(format: "%d:%02d", seconds / 60, seconds % 60)
            }
        }
    }

    private func drawStyles() {
        styleButton.setTitle(Self.styles.first { $0.0 == style }?.1 ?? "Formal", for: .normal)
        styleButton.menu = UIMenu(title: "Style", children: Self.styles.map { id, name in
            UIAction(title: name, state: id == style ? .on : .off) { [weak self] _ in self?.onStyle(id) }
        })
    }

    // MARK: Keys

    private func drawKeys() {
        rows.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let keys = Self.pages[page]
        for line in keys.prefix(2) { rows.addArrangedSubview(row(line.map { textKey(String($0)) })) }

        let symbols = KeyButton(title: page == 0 ? "#+=" : "123", small: true)
        symbols.press = { [weak self] in
            guard let self else { return }
            page = 1 - page
            drawKeys()
        }
        let delete = KeyButton(symbol: "delete.left", label: "Delete")
        delete.press = { [weak self] in self?.onKey(.delete) }
        delete.repeats = true
        let marks = row(keys[2].map { textKey(String($0)) })
        let third = UIStackView(arrangedSubviews: [symbols, marks, delete])
        third.spacing = 12
        rows.addArrangedSubview(third)

        let space = KeyButton(title: "space", small: true)
        space.press = { [weak self] in self?.onKey(.space) }
        enterKey.press = { [weak self] in self?.onKey(.enter) }
        let fourth = UIStackView(arrangedSubviews: [letters, space, enterKey])
        fourth.spacing = 6
        rows.addArrangedSubview(fourth)
        NSLayoutConstraint.activate([
            symbols.widthAnchor.constraint(equalTo: third.widthAnchor, multiplier: 0.12), delete.widthAnchor.constraint(equalTo: symbols.widthAnchor),
            letters.widthAnchor.constraint(equalTo: fourth.widthAnchor, multiplier: 0.24), enterKey.widthAnchor.constraint(equalTo: letters.widthAnchor),
        ])
    }
    private func row(_ keys: [KeyButton]) -> UIStackView {
        let row = UIStackView(arrangedSubviews: keys)
        row.distribution = .fillEqually
        row.spacing = 6
        return row
    }
    private func textKey(_ text: String) -> KeyButton {
        let key = KeyButton(title: text)
        key.press = { [weak self] in self?.onKey(.text(text)) }
        return key
    }
}

final class KeyButton: UIButton {
    var press: () -> Void = {}
    var repeats = false
    private let normal: UIColor
    private var timer: Timer?

    init(title: String? = nil, symbol: String? = nil, small: Bool = false, label: String? = nil) {
        let special = small && title != "space" || symbol != nil
        normal = UIColor { dark in
            dark.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: special ? 0.12 : 0.28) : special ? UIColor(red: 0.68, green: 0.7, blue: 0.74, alpha: 1) : .white
        }
        super.init(frame: .zero)
        backgroundColor = normal
        layer.cornerRadius = 6
        layer.shadowOpacity = 0.25
        layer.shadowRadius = 0
        layer.shadowOffset = CGSize(width: 0, height: 1)
        setTitle(title, for: .normal)
        setTitleColor(.label, for: .normal)
        titleLabel?.font = .systemFont(ofSize: small ? 16 : 23)
        titleLabel?.adjustsFontSizeToFitWidth = true
        if let symbol { setImage(UIImage(systemName: symbol), for: .normal); tintColor = .label }
        accessibilityLabel = label ?? title
        addAction(UIAction { [weak self] _ in self?.down() }, for: .touchDown)
        addAction(UIAction { [weak self] _ in self?.up() }, for: [.touchUpInside, .touchUpOutside, .touchCancel])
    }
    required init?(coder: NSCoder) { fatalError() }

    private func down() {
        backgroundColor = UIColor.systemGray3
        UIDevice.current.playInputClick()
        press()
        guard repeats else { return }
        timer = Timer.scheduledTimer(withTimeInterval: 0.45, repeats: false) { [weak self] _ in
            self?.timer = Timer.scheduledTimer(withTimeInterval: 0.09, repeats: true) { [weak self] _ in self?.press() }
        }
    }
    private func up() {
        backgroundColor = normal
        timer?.invalidate()
    }
}

/// White bars that follow the voice, as in the app.
final class WaveView: UIView {
    enum Mode { case off, voice, waiting }
    var mode = Mode.off { didSet { mode == .off ? link?.invalidate() : run() } }
    private var bars: [CALayer] = []
    private var link: CADisplayLink?
    private var target: CGFloat = 0
    private var level: CGFloat = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        isAccessibilityElement = false
        bars = (0..<15).map { _ in
            let bar = CALayer()
            bar.backgroundColor = UIColor.white.cgColor
            bar.cornerRadius = 1.5
            layer.addSublayer(bar)
            return bar
        }
    }
    required init?(coder: NSCoder) { fatalError() }

    func push(_ value: Float) { target = min(1, CGFloat(max(0, value - 0.003)).squareRoot() * 3.2) }

    private func run() {
        link?.invalidate()
        level = 0
        target = 0
        link = CADisplayLink(target: Follower(self), selector: #selector(Follower.step))
        link?.add(to: .main, forMode: .common)
    }
    fileprivate func step(_ now: Double) {
        level += (target - level) * (target > level ? 0.45 : 0.14)
        target *= 0.94
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for (i, bar) in bars.enumerated() {
            let shape = 1 - abs(CGFloat(i) - 7) / 8 * 0.55
            let move = 0.62 + 0.38 * sin(now * 11 + Double(i) * 1.7) * cos(now * 4.8 + Double(i))
            let height = mode == .voice ? 4 + 22 * level * shape * move : 4
            bar.opacity = mode == .waiting ? Float(0.3 + 0.7 * pow(max(0, sin(now * 5 - Double(i) * 0.45)), 3)) : 1
            bar.frame = CGRect(x: CGFloat(i) * 6.2, y: (bounds.height - height) / 2, width: 3, height: height)
        }
        CATransaction.commit()
    }
    private final class Follower: NSObject {
        weak var view: WaveView?
        init(_ view: WaveView) { self.view = view }
        @objc func step(_ link: CADisplayLink) { if let view { view.step(link.timestamp) } else { link.invalidate() } }
    }
}
