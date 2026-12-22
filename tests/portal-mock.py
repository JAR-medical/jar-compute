"""Stand-in for xdg-desktop-portal: grants everything and prints each call as a line of JSON.
Also plays the accessibility bus, with a few running apps.

Commands on stdin: "Activated ID" and "Deactivated ID" press and release a shortcut, "deny" refuses the next question,
"fail" refuses the next key.
"""
import json
import os

from gi.repository import Gio, GLib

PATH = "/org/freedesktop/portal/desktop"
SHORTCUTS = "org.freedesktop.portal.GlobalShortcuts"
REMOTE = "org.freedesktop.portal.RemoteDesktop"
METHODS = {
    "org.freedesktop.host.portal.Registry": {"Register": ("s a{sv}", "")},
    SHORTCUTS: {
        "CreateSession": ("a{sv}", "o"),
        "BindShortcuts": ("o a(sa{sv}) s a{sv}", "o"),
        "ConfigureShortcuts": ("o s a{sv}", ""),
    },
    REMOTE: {
        "CreateSession": ("a{sv}", "o"),
        "SelectDevices": ("o a{sv}", "o"),
        "Start": ("o s a{sv}", "o"),
        "NotifyKeyboardKeycode": ("o a{sv} i u", ""),
        "NotifyKeyboardKeysym": ("o a{sv} i u", ""),
    },
}


def interface_xml():
    out = ["<node>"]
    for iface, methods in METHODS.items():
        out.append(f'<interface name="{iface}"><property name="version" type="u" access="read"/>')
        for name, (args, result) in methods.items():
            out.append(f'<method name="{name}">')
            out += [f'<arg type="{a}" direction="in"/>' for a in args.split()]
            out += [f'<arg type="{result}" direction="out"/>'] if result else []
            out.append("</method>")
        out.append("</interface>")
    return "".join(out + ["</node>"])


ACCESSIBLE = """<node><interface name="org.a11y.atspi.Accessible"><property name="Name" type="s" access="read"/>
<method name="GetChildren"><arg type="a(so)" direction="out"/></method>
<method name="GetState"><arg type="au" direction="out"/></method></interface></node>"""
A11Y_BUS = '<node><interface name="org.a11y.Bus"><method name="GetAddress"><arg type="s" direction="out"/></method></interface></node>'
A11Y_ROOT = "/org/a11y/atspi/accessible/root"
APPS = {"gnome-shell": True, "Hanging App": True, "Files": False, "org.gnome.TextEditor": True}  # name: has the focus

loop = GLib.MainLoop()
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
state = {"client": None, "session": None, "deny": False, "fail": False, "tokens": 0}
keys = []


def answer_key():
    """Takes the newest first: the real portal works on calls in parallel, so keys sent at once can overtake each other."""
    line, invocation = keys.pop()
    print(line, flush=True)
    if state["fail"]:
        state["fail"] = False
        invocation.return_dbus_error("org.freedesktop.portal.Error.Failed", "refused")
    else:
        invocation.return_value(None)
    return False


def on_call(_bus, sender, _path, iface, method, params, invocation):
    args = params.unpack()
    line = json.dumps({"iface": iface.rsplit(".", 1)[-1], "method": method, "args": args})
    if method.startswith("Notify"):
        keys.append((line, invocation))
        GLib.timeout_add(5, answer_key)
        return
    print(line, flush=True)
    if not METHODS[iface][method][1]:
        invocation.return_value(None)
        return
    options = next(a for a in reversed(args) if isinstance(a, dict))
    who = sender[1:].replace(".", "_")
    request = f"{PATH}/request/{who}/{options['handle_token']}"
    invocation.return_value(GLib.Variant("(o)", (request,)))
    results = {}
    if method == "CreateSession":
        session = f"{PATH}/session/{who}/{options['session_handle_token']}"
        results["session_handle"] = GLib.Variant("s", session)
        if iface == SHORTCUTS:
            state.update(client=sender, session=session)
    elif method == "BindShortcuts":
        results["shortcuts"] = GLib.Variant(
            "a(sa{sv})",
            [(i, {"trigger_description": GLib.Variant("s", "Press " + p["preferred_trigger"])}) for i, p in args[1]],
        )
    elif method == "Start":
        state["tokens"] += 1
        results["devices"] = GLib.Variant("u", 1)
        results["restore_token"] = GLib.Variant("s", f"token-{state['tokens']}")
    code = 0
    if state["deny"] and method in ("BindShortcuts", "Start"):
        code, results, state["deny"] = 1, {}, False
    signal = GLib.Variant("(ua{sv})", (code, results))
    GLib.idle_add(lambda: bus.emit_signal(sender, request, "org.freedesktop.portal.Request", "Response", signal) and False)


def on_accessible(_bus, _sender, path, _iface, method, _params, invocation):
    me = bus.get_unique_name()
    name = None if path == A11Y_ROOT else list(APPS)[int(path.split("/")[2])]
    if method == "GetState":
        invocation.return_value(GLib.Variant("(au)", ([2 if APPS[name] else 0, 0],)))
    elif name is None:
        invocation.return_value(GLib.Variant("(a(so))", ([(me, f"/app/{i}") for i in range(len(APPS))],)))
    elif name != "Hanging App":
        invocation.return_value(GLib.Variant("(a(so))", ([(me, f"{path}/window")],)))


def play_accessibility():
    address = GLib.Variant("(s)", (os.environ["DBUS_SESSION_BUS_ADDRESS"],))
    bus.register_object("/org/a11y/bus", Gio.DBusNodeInfo.new_for_xml(A11Y_BUS).interfaces[0], lambda *a: a[-1].return_value(address), None, None)
    accessible = Gio.DBusNodeInfo.new_for_xml(ACCESSIBLE).interfaces[0]
    for path in [A11Y_ROOT] + [f"/app/{i}{window}" for i in range(len(APPS)) for window in ("", "/window")]:
        name = "" if path == A11Y_ROOT else list(APPS)[int(path.split("/")[2])]
        bus.register_object(path, accessible, on_accessible, lambda *_, name=name: GLib.Variant("s", name), None)
    for name in ("org.a11y.Bus", "org.a11y.atspi.Registry"):
        Gio.bus_own_name_on_connection(bus, name, Gio.BusNameOwnerFlags.NONE, None, None)


def on_command(fd, _condition):
    data = os.read(fd, 4096).decode()
    if not data:
        loop.quit()
        return False
    for line in data.splitlines():
        signal, _, shortcut = line.partition(" ")
        if signal in ("deny", "fail"):
            state[signal] = True
            print(json.dumps({"method": signal}), flush=True)
        else:
            bus.emit_signal(state["client"], PATH, SHORTCUTS, signal, GLib.Variant("(osta{sv})", (state["session"], shortcut, 1, {})))
    return True


for info in Gio.DBusNodeInfo.new_for_xml(interface_xml()).interfaces:
    bus.register_object(PATH, info, on_call, lambda *_: GLib.Variant("u", 2), None)
play_accessibility()
Gio.bus_own_name_on_connection(bus, "org.freedesktop.portal.Desktop", Gio.BusNameOwnerFlags.NONE, lambda *_: print('{"ready":true}', flush=True), None)
GLib.io_add_watch(0, GLib.IO_IN | GLib.IO_HUP, on_command)
loop.run()
