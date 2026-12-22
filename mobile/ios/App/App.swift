import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let pages = PagesViewController()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = pages
        window.makeKeyAndVisible()
        self.window = window
        open(options.urlContexts)
    }
    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) { open(contexts) }
    func sceneDidBecomeActive(_ scene: UIScene) { pages.refresh() }

    /// jarvoice://dictate, jarvoice://settings and jarvoice://home, all opened by the keyboard.
    private func open(_ contexts: Set<UIOpenURLContext>) {
        guard let url = contexts.first?.url else { return }
        if url.host() == "dictate" { pages.dictateForKeyboard() }
        if let page = url.host(), ["settings", "home"].contains(page) { pages.core.run("open", ["page": page]) }
    }
}
