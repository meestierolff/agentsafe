import XCTest
@testable import AgentSafeCore

/// What leaves the app on purpose: the scan summary people post, the upgrade line, and
/// the Team report. The summary must carry counts and nothing else.
final class SharingTests: XCTestCase {
    var home: URL!
    let salt = Data([9, 9, 9])
    lazy var scanner = SecretScanner(fingerprint: { Fingerprint.of($0, salt: self.salt) })

    // Planted wherever a name could hide: the home folder, a client's project, a git remote.
    let userName = "sentineluser"
    let clientName = "clientcorp"
    let account = "sentinel-account"

    override func setUp() {
        home = Fake.tempDir().appendingPathComponent("Users/\(userName)")
        try! FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    }
    override func tearDown() { try? FileManager.default.removeItem(at: home.deletingLastPathComponent().deletingLastPathComponent()) }

    @discardableResult
    func write(_ relative: String, _ text: String) -> URL {
        let url = home.appendingPathComponent(relative)
        try! FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try! text.write(to: url, atomically: true, encoding: .utf8)
        return url
    }

    func transcriptLine(_ secret: String) -> String { #"{"type":"tool_result","content":"KEY="# + secret + #"\n"}"# }

    /// A real scan of planted files, plus history copies as the git reader makes them.
    func plantedFindings() -> [Finding] {
        write(".claude/projects/-Users-\(userName)-\(clientName)/s1.jsonl",
              [transcriptLine(Fake.anthropic), transcriptLine(Fake.stripeLive), transcriptLine(Fake.anthropic)].joined(separator: "\n"))
        write(".zsh_history", ": 1:0;export GITHUB_TOKEN=\(Fake.github)\n")
        write("code/\(clientName)-app/.env", "SENTINEL_VARIABLE_NAME=\(Fake.openAIProject)\n")
        var findings = scanner.scanAll(SourceCatalog.standard(home: home))
        let repository = home.appendingPathComponent("code/\(clientName)-app").path
        let print = Fingerprint.of(Fake.stripeLive, salt: salt)
        func history(_ pushedTo: String?, count: Int, file: String) -> Finding {
            var finding = Finding(id: "h-\(file)", ruleID: "stripe-live", service: "Stripe", name: "STRIPE_KEY", preview: Redactor.preview(Fake.stripeLive),
                                  fingerprint: print, path: Finding.gitPath(commonDirectory: repository + "/.git", pathInRepository: file),
                                  line: 1, count: count, kind: .gitHistory, sourceLabel: "Git history", firstSeen: Date(), lastSeen: Date(), status: .open,
                                  git: GitLocation(repository: repository, pathInRepository: file, pushedTo: pushedTo, inHead: false, committedByUser: true))
            finding.count = count
            return finding
        }
        findings.append(history("github.com/\(account)/\(clientName)-app", count: 3, file: ".env"))
        findings.append(history(nil, count: 2, file: ".env.local"))
        return findings
    }

    // MARK: Copy scan summary

    func testSummaryCanOnlyHoldNumbers() {
        let counts = ScanSummaryCounts(keysFound: 1, leakedCopies: 2, copiesInGitHistory: 3, pushedCopies: 1)
        let children = Mirror(reflecting: counts).children
        XCTAssertFalse(children.isEmpty)
        for child in children {
            XCTAssertTrue(child.value is Int, "\(child.label ?? "?") is \(type(of: child.value)); the summary must hold numbers only")
        }
    }

    func testSummaryNeverContainsKeyMaterialPathsUserNamesOrAccounts() throws {
        let findings = plantedFindings()
        XCTAssertGreaterThanOrEqual(findings.count, 5, "the planted files were found")
        let counts = ScanSummaryCounts.compute(listed: findings)
        let shared = counts.text + "\n" + counts.lines.map { "\($0.value) \($0.label)" }.joined(separator: "\n")

        var forbidden: [String] = [userName, clientName, account, "SENTINEL_VARIABLE_NAME", "GITHUB_TOKEN", "STRIPE_KEY", home.path, "/Users/", "~/", ".env", ".jsonl", "zsh"]
        for key in [Fake.anthropic, Fake.stripeLive, Fake.github, Fake.openAIProject] {
            forbidden += [key, String(key.prefix(10)), String(key.suffix(6)), Redactor.preview(key), Fingerprint.of(key, salt: salt)]
        }
        for finding in findings {
            // Not `sourceLabel`: it is a fixed category ("Git history"), which the summary is meant to say.
            forbidden += [finding.preview, finding.fingerprint, finding.path, finding.id, finding.service, finding.ruleID]
            forbidden += [finding.name, finding.git?.repository, finding.git?.pathInRepository, finding.git?.pushedTo].compactMap { $0 }
        }
        for item in Set(forbidden) where !item.isEmpty {
            XCTAssertFalse(shared.localizedCaseInsensitiveContains(item), "the summary contains \(item)")
        }

        // And the exact text, so nothing else can be in it either.
        XCTAssertEqual(counts, ScanSummaryCounts(keysFound: 4, leakedCopies: 9, copiesInGitHistory: 5, pushedCopies: 3))
        XCTAssertEqual(counts.text, """
        AgentSafe scanned my Mac:
        4 keys found
        9 leaked copies
        5 copies in git history (3 pushed, 2 not pushed)
        Counts only. No keys, paths or names. safeagent.live
        """)
    }

    func testSummaryLabelsComeFromAFixedList() {
        let allowed: Set<String> = ["key found", "keys found", "leaked copy", "leaked copies", "copy in git history", "copies in git history", "pushed", "not pushed"]
        for counts in [ScanSummaryCounts(keysFound: 1, leakedCopies: 1, copiesInGitHistory: 1, pushedCopies: 1), ScanSummaryCounts(keysFound: 0, leakedCopies: 7, copiesInGitHistory: 2, pushedCopies: 0)] {
            for line in counts.lines { XCTAssertTrue(allowed.contains(line.label), line.label) }
        }
    }

    func testRotatedAndIgnoredKeysAreNotCounted() {
        var findings = plantedFindings()
        for index in findings.indices where findings[index].service == "Stripe" { findings[index].status = .rotated }
        let counts = ScanSummaryCounts.compute(listed: findings)
        XCTAssertEqual(counts.copiesInGitHistory, 0)
        XCTAssertEqual(counts.keysFound, 3)
    }

    // MARK: Upgrade line

    func testUpgradeLineCountsOnlyWhatOneClickRemovalRemoves() {
        var findings = plantedFindings()
        // Transcript: 3 copies (one key twice, one once). Shell history: 1. The .env file,
        // and git history are never rewritten, so they are not promised.
        XCTAssertEqual(UpgradeOffer.compute(listed: findings), UpgradeOffer(copies: 4, files: 2))
        XCTAssertEqual(UpgradeOffer.compute(listed: findings).headline, "4 leaked copies in 2 files.")

        // A copy already removed, or a database, is not offered again.
        let history = findings.firstIndex { $0.kind == .shellHistory }!
        findings[history].localCopyRemovedAt = Date()
        XCTAssertEqual(UpgradeOffer.compute(listed: findings), UpgradeOffer(copies: 3, files: 1))
        let db = Finding(id: "db", ruleID: "x", service: "OpenAI", name: nil, preview: "sk-…", fingerprint: "f", path: "/x/state.vscdb", line: 1, count: 4,
                         kind: .agentTranscript, sourceLabel: "Cursor chats", firstSeen: Date(), lastSeen: Date(), status: .open)
        XCTAssertEqual(UpgradeOffer.compute(listed: findings + [db]), UpgradeOffer(copies: 3, files: 1))
        XCTAssertEqual(UpgradeOffer(copies: 1, files: 1).headline, "1 leaked copy in 1 file.")
    }

    func testUpgradeLineShowsOnceAfterAScanYouStarted() {
        let offer = UpgradeOffer(copies: 12, files: 3)
        XCTAssertTrue(UpgradeOffer.shouldShow(offer, userStarted: true, licensed: false, dismissedAt: nil))
        XCTAssertFalse(UpgradeOffer.shouldShow(offer, userStarted: false, licensed: false, dismissedAt: nil), "never after the catch-up scan at launch")
        XCTAssertFalse(UpgradeOffer.shouldShow(offer, userStarted: true, licensed: true, dismissedAt: nil))
        XCTAssertFalse(UpgradeOffer.shouldShow(UpgradeOffer(copies: 0, files: 0), userStarted: true, licensed: false, dismissedAt: nil))
        XCTAssertFalse(UpgradeOffer.shouldShow(offer, userStarted: true, licensed: false, dismissedAt: 12), "Not now sticks")
    }

    // MARK: Team report

    func testTeamReportListsLocationsButNeverAKey() throws {
        let findings = plantedFindings()
        let entries = ChecklistEntry.entries(listed: findings) { KeyCatalog.profile(ruleID: $0.ruleID, preview: $0.preview) }
        let context = TeamScanReport.Context(generated: Date(timeIntervalSince1970: 1_795_000_000), appVersion: "0.5.0") { [home] path in
            path.hasPrefix(home!.path) ? "~" + path.dropFirst(home!.path.count) : path
        }
        let report = TeamScanReport.markdown(entries: entries, listed: findings, context: context)

        XCTAssertTrue(report.contains("~/.claude/projects/-Users-\(userName)-\(clientName)/s1.jsonl, line 1, 2 copies"), report)
        XCTAssertTrue(report.contains("~/.zsh_history, line 1"))
        XCTAssertTrue(report.contains("Git history: ~/code/\(clientName)-app, .env (3 versions, pushed to github.com/\(account)/\(clientName)-app)"))
        XCTAssertTrue(report.contains("- Leaked copies: 9, in 4 files"))
        XCTAssertTrue(report.contains("- In git history: 5 copies (3 pushed, 2 not pushed)"))
        XCTAssertTrue(report.contains("- Other keys only in .env and credential files: 1"))

        for key in [Fake.anthropic, Fake.stripeLive, Fake.github, Fake.openAIProject] {
            for piece in [key, String(key.prefix(12)), Redactor.preview(key), Fingerprint.of(key, salt: salt)] {
                XCTAssertFalse(report.contains(piece), "the report contains key material: \(piece)")
            }
        }
        for finding in findings { XCTAssertFalse(report.contains(finding.fingerprint)) }
    }

    // MARK: Team licence

    func testTeamLicenceSignedByTheWebsiteIsATeamLicence() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../shared/license-test-vector.json").standardized
        let vector = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        let publicKey = Data(base64Encoded: vector["publicKeyBase64"] as! String)!
        let team = try LicenseVerifier.verify(vector["teamLicense"] as! String, publicKey: publicKey)
        XCTAssertTrue(team.isTeam)
        XCTAssertEqual(team.seats, 5)
        XCTAssertEqual(team.id, "lic_test_0002")
        let personal = try LicenseVerifier.verify(vector["license"] as! String, publicKey: publicKey)
        XCTAssertFalse(personal.isTeam)
        XCTAssertNil(personal.seats)
    }
}
