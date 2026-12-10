//
//  ViewController.swift
//  Downlink
//
//  Created by ayong on 2026/7/17.
//

import Cocoa
import SafariServices
import ServiceManagement
import WebKit

let extensionBundleIdentifier = "cc.winapps.downlink.extension"

class ViewController: NSViewController, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler {

    @IBOutlet var webView: WKWebView!

    private var safariStatusQueryInFlight = false
    private var lastSafariExtensionEnabled: Bool?

    private let sharedRules = UserDefaults(suiteName: "62XL762G8S.cc.winapps.downlink.rules")
    private static let defaultRuleFeed = "https://raw.githubusercontent.com/007ayong/Downlink/master/safari-rules.json"
    private var ruleSyncInFlight = false
    private var ruleSyncTimer: Timer?
    private var ruleCommitLookupInFlight = false

    private struct RuleFeed: Decodable {
        let schemaVersion: Int
        let rules: [String]
        let iframeRules: [String]?
    }

    private struct FeedCommit: Decodable {
        let sha: String
    }

    private func lookupDefaultFeedCommit(_ feed: RuleFeed, data feedData: Data, etag: String, in shared: UserDefaults) {
        guard !ruleCommitLookupInFlight else { return }
        ruleCommitLookupInFlight = true
        let endpoint = URL(string: "https://api.github.com/repos/007ayong/Downlink/commits?sha=master&path=safari-rules.json&per_page=1")!
        func finish(_ sha: String? = nil) {
            DispatchQueue.main.async { [weak self] in
                guard let self = self else { return }
                self.ruleCommitLookupInFlight = false
                guard let sha,
                      self.ruleFeedSource(shared) == Self.defaultRuleFeed,
                      var snapshot = shared.dictionary(forKey: "remoteRuleSnapshot"),
                      snapshot["source"] as? String == Self.defaultRuleFeed,
                      snapshot["etag"] as? String == etag,
                      snapshot["rules"] as? [String] == feed.rules,
                      snapshot["iframeRules"] as? [String] == (feed.iframeRules ?? []) else { return }
                snapshot["commit"] = sha
                shared.set(snapshot, forKey: "remoteRuleSnapshot")
                self.showRules()
            }
        }
        let request = URLRequest(url: endpoint, timeoutInterval: 5)
        URLSession.shared.dataTask(with: request) { data, response, _ in
            guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                  let data, data.count <= 65_536,
                  let sha = (try? JSONDecoder().decode([FeedCommit].self, from: data))?.first?.sha,
                  sha.range(of: #"^[a-f0-9]{40}$"#, options: .regularExpression) != nil,
                  let pinned = URL(string: "https://raw.githubusercontent.com/007ayong/Downlink/\(sha)/safari-rules.json") else {
                finish()
                return
            }
            URLSession.shared.dataTask(with: URLRequest(url: pinned, timeoutInterval: 5)) { data, response, _ in
                // Raw master and the commits API can briefly disagree after a push. Only label matching content.
                guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                      let data, data == feedData else {
                    finish()
                    return
                }
                finish(sha)
            }.resume()
        }.resume()
    }

    private func ruleFeedSource(_ store: UserDefaults) -> String {
        // An explicitly saved empty value disables the feed, whereas a missing value uses the default.
        store.string(forKey: "ruleFeedURL") ?? Self.defaultRuleFeed
    }

    private func showRules(_ status: String = "", localRequest: String = "", localError: Bool = false) {
        let snapshot = sharedRules?.dictionary(forKey: "remoteRuleSnapshot")
        let iframeRules = snapshot?["iframeRules"] as? [String] ?? []
        let state: [String: String] = [
            "source": sharedRules.map(ruleFeedSource) ?? "",
            "rules": sharedRules?.string(forKey: "localRules") ?? sharedRules?.string(forKey: "initialRules") ?? "",
            "remoteCount": (snapshot?["rules"] as? [String]).map { String(Set($0).count + Set(iframeRules).count) } ?? "",
            "remoteCommit": snapshot?["commit"] as? String ?? "",
            "status": status,
            "localRequest": localRequest,
            "localError": localError ? "true" : "false"
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: state),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("showRules(\(json))", completionHandler: nil)
    }

    private func validRule(_ rule: String) -> Bool {
        let exact = rule.hasPrefix("=")
        let pattern = exact ? String(rule.dropFirst()) : rule
        let format = #"^(?:(?:https?)://)?(\*\.)?([a-zA-Z0-9.-]+)(?::[0-9]+)?(/[^\s?#,\\]*)?(?:\?[^\s&=#*,]+=[^\s&#*,]*)?$"#
        guard rule.utf8.count <= 512,
              let regex = try? NSRegularExpression(pattern: format, options: .caseInsensitive),
              let match = regex.firstMatch(in: pattern, range: NSRange(pattern.startIndex..., in: pattern)),
              let hostRange = Range(match.range(at: 2), in: pattern) else { return false }
        let host = pattern[hostRange]
        let path = Range(match.range(at: 3), in: pattern).map { pattern[$0] } ?? "/"
        if match.range(at: 1).location != NSNotFound,
           host.range(of: #"^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$"#, options: .regularExpression) == nil ||
           host.range(of: #"^\d+(?:\.\d+){3}$"#, options: .regularExpression) != nil {
            return false
        }
        if host == "127.0.0.1", (!exact && path == "/") || path.hasPrefix("/downlink-dnr/") {
            return false
        }
        return exact || path.split(separator: "/").allSatisfy { !$0.contains("*") || $0 == "*" }
    }

    @objc private func syncRules() {
        guard !ruleSyncInFlight, let shared = sharedRules else { return }
        let source = ruleFeedSource(shared)
        guard !source.isEmpty, let url = URL(string: source) else { return }
        ruleSyncInFlight = true
        showRules("正在同步…")
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        let snapshot = shared.dictionary(forKey: "remoteRuleSnapshot")
        if snapshot?["source"] as? String == source,
           snapshot?["iframeRules"] is [String],
           source != Self.defaultRuleFeed || snapshot?["commit"] != nil,
           let etag = snapshot?["etag"] as? String, !etag.isEmpty {
            request.setValue(etag, forHTTPHeaderField: "If-None-Match")
        }
        URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.ruleSyncInFlight = false
                guard self.ruleFeedSource(shared) == source else {
                    self.syncRules()
                    return
                }
                if let http = response as? HTTPURLResponse, http.url?.scheme == "https" {
                    if http.statusCode == 304, snapshot?["source"] as? String == source {
                        self.showRules("已是最新规则")
                        return
                    }
                    if http.statusCode == 200, let data = data, data.count <= 32_768,
                       let feed = try? JSONDecoder().decode(RuleFeed.self, from: data),
                       feed.schemaVersion == 1,
                       feed.rules.count + (feed.iframeRules?.count ?? 0) <= 32,
                       (feed.rules + (feed.iframeRules ?? [])).allSatisfy(self.validRule) {
                        let etag = http.allHeaderFields.first { String(describing: $0.key).lowercased() == "etag" }?.value as? String ?? ""
                        shared.set([
                            "source": source, "rules": feed.rules,
                            "iframeRules": feed.iframeRules ?? [], "etag": etag
                        ], forKey: "remoteRuleSnapshot")
                        self.showRules("在线规则已同步")
                        if source == Self.defaultRuleFeed {
                            self.lookupDefaultFeedCommit(feed, data: data, etag: etag, in: shared)
                        }
                        return
                    }
                }
                self.showRules("同步失败，继续使用上次有效规则")
            }
        }.resume()
    }

    deinit {
        ruleSyncTimer?.invalidate()
        NotificationCenter.default.removeObserver(self)
    }

    override func viewDidLoad() {
        super.viewDidLoad()

        NotificationCenter.default.addObserver(self, selector: #selector(refreshDashboard),
            name: NSApplication.didBecomeActiveNotification, object: nil)
        self.webView.navigationDelegate = self

        self.webView.configuration.userContentController.add(self, name: "controller")

        self.webView.loadFileURL(Bundle.main.url(forResource: "Main", withExtension: "html")!, allowingReadAccessTo: Bundle.main.resourceURL!)
    }

    override func viewDidAppear() {
        super.viewDidAppear()
        view.window?.delegate = self
    }

    private func hideSetupWindow() {
        view.window?.orderOut(nil)
        _ = NSApp.setActivationPolicy(.accessory)
    }

    // The red close button hides only the setup UI. Returning false prevents
    // AppKit from closing the host window and ending the bridge lifecycle.
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        hideSetupWindow()
        return false
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        refreshDashboard()
        syncRules()
        ruleSyncTimer?.invalidate()
        ruleSyncTimer = Timer.scheduledTimer(withTimeInterval: 3600, repeats: true) { [weak self] _ in
            self?.syncRules()
        }
    }

    @objc private func refreshDashboard() {
        guard isViewLoaded else { return }
        refreshLoginItemState()
        showRules()
        guard !safariStatusQueryInFlight else { return }
        safariStatusQueryInFlight = true
        querySafariExtensionStatus(retriesRemaining: 2)
    }

    private func querySafariExtensionStatus(retriesRemaining: Int) {
        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionBundleIdentifier) { [weak self] state, error in
            let enabled = error == nil ? state?.isEnabled : nil
            DispatchQueue.main.async {
                guard let self = self else { return }
                if enabled == nil, retriesRemaining > 0 {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
                        self?.querySafariExtensionStatus(retriesRemaining: retriesRemaining - 1)
                    }
                    return
                }

                self.safariStatusQueryInFlight = false
                if let enabled = enabled { self.lastSafariExtensionEnabled = enabled }
                let value = self.lastSafariExtensionEnabled.map { $0 ? "true" : "false" } ?? "null"
                self.webView.evaluateJavaScript("show(\(value), \(enabled == nil))")
            }
        }
    }

    @objc private func refreshLoginItemState() {
        guard isViewLoaded,
              let data = try? JSONSerialization.data(withJSONObject: LoginItemController.state().merging(["error": LoginItemController.registrationError ?? ""], uniquingKeysWith: { current, _ in current })),
              let json = String(data: data, encoding: .utf8) else { return }
        self.webView.evaluateJavaScript("showLoginItem(\(json))", completionHandler: nil)
        if let app = NSApp.delegate as? AppDelegate,
           let serviceData = try? JSONSerialization.data(withJSONObject: ["running": app.serviceRunning, "error": app.serviceError ?? ""]),
           let serviceJSON = String(data: serviceData, encoding: .utf8) {
            self.webView.evaluateJavaScript("showService(\(serviceJSON))", completionHandler: nil)
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if let payload = message.body as? [String: String] {
            let localRequest = payload["localRequest"] ?? ""
            guard let shared = sharedRules else {
                showRules("共享规则存储不可用", localRequest: localRequest, localError: true)
                return
            }
            if payload["command"] == "save-rules", let text = payload["rules"] {
                let rules = text.components(separatedBy: CharacterSet(charactersIn: ",\n"))
                    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
                guard rules.count <= 32, rules.allSatisfy({ rule in
                    guard rule.hasPrefix("iframe:") else { return validRule(rule) }
                    return rule.utf8.count <= 512 && validRule(String(rule.dropFirst("iframe:".count)))
                }) else {
                    showRules("请检查规则格式，每组最多 32 条", localRequest: localRequest, localError: true)
                    return
                }
                shared.set(rules.joined(separator: ", "), forKey: "localRules")
                showRules("本地规则已保存", localRequest: localRequest)
            } else if payload["command"] == "sync-rules", let text = payload["source"] {
                let source = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if source.isEmpty {
                    shared.set("", forKey: "ruleFeedURL")
                    shared.removeObject(forKey: "remoteRuleSnapshot")
                    showRules("已停用在线规则")
                    return
                }
                guard let url = URLComponents(string: source), url.scheme == "https",
                      let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
                      url.fragment == nil, url.url != nil else {
                    showRules("请输入有效的 HTTPS 规则地址")
                    return
                }
                shared.set(source, forKey: "ruleFeedURL")
                syncRules()
            } else if payload["command"] == "reset-rules" {
                shared.removeObject(forKey: "localRules")
                showRules("已恢复原有规则", localRequest: localRequest)
            }
            return
        }
        guard let command = message.body as? String else { return }
        if command == "close-panel" {
            hideSetupWindow()
            return
        }
        if command == "quit-downlink" {
            NSApp.terminate(self)
            return
        }
        if command == "toggle-service", let app = NSApp.delegate as? AppDelegate {
            if app.serviceRunning {
                let alert = NSAlert()
                alert.messageText = "停止后台服务？"
                alert.informativeText = "Safari 下载接管可能不可用。你可以随时在此重新启动服务；登录时启动设置不会改变。"
                alert.addButton(withTitle: "停止服务")
                alert.addButton(withTitle: "取消")
                if alert.runModal() == .alertFirstButtonReturn { app.stopService() }
            } else { app.startService() }
            refreshDashboard()
            return
        }
        if command == "refresh" { refreshDashboard(); return }
        if command == "read-rules" { showRules(); return }
        if command == "login-settings" {
            if #available(macOS 13.0, *) { SMAppService.openSystemSettingsLoginItems() }
            return
        }
        if command == "login-enable" || command == "login-disable" {
            if #available(macOS 13.0, *) {
                let action = LoginItemController.state()["action"]
                if command == "login-enable", action == "register" {
                    LoginItemController.setEnabled(true)
                } else if command == "login-disable", action == "unregister" {
                    LoginItemController.setEnabled(false)
                }
            }
            refreshLoginItemState()
            return
        }
        guard command == "open-preferences" else { return }

        SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionBundleIdentifier) { [weak self] error in
            DispatchQueue.main.async {
                if let error = error {
                    let alert = NSAlert()
                    alert.messageText = "无法打开 Safari 设置"
                    alert.informativeText = error.localizedDescription
                    alert.runModal()
                }
                self?.refreshDashboard()
            }
        }
    }

}
