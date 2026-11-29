import Foundation

// What leaves the app on purpose: a summary to post, the upgrade line after a scan, and
// the Team scan report. Each is built here, from findings, so it can be tested for what
// it must never contain.

// MARK: - Copy scan summary

/// What "Copy scan summary" shares, as text and as an image: counts and nothing else.
///
/// Every stored property is an `Int`. There is no field a key, a preview, a path, a user
/// name, a repository or a provider account could be put in, and a test checks that this
/// stays true. The text and the image are both drawn from `lines`, which are fixed words
/// around these numbers.
public struct ScanSummaryCounts: Equatable, Sendable {
    /// Distinct open keys found anywhere: leaked, or in .env and credential files.
    public let keysFound: Int
    /// Open copies that should not exist: in transcripts, agent configs, shell history and git history.
    public let leakedCopies: Int
    /// Of those, copies in git history (one per file version that holds the key).
    public let copiesInGitHistory: Int
    /// Of the git history copies, those in commits a remote has.
    public let pushedCopies: Int

    public var notPushedCopies: Int { copiesInGitHistory - pushedCopies }

    public init(keysFound: Int, leakedCopies: Int, copiesInGitHistory: Int, pushedCopies: Int) {
        self.keysFound = keysFound; self.leakedCopies = leakedCopies
        self.copiesInGitHistory = copiesInGitHistory; self.pushedCopies = pushedCopies
    }

    /// Counted over the findings the app lists (see `ListedFindings`), open ones only.
    public static func compute(listed: [Finding]) -> ScanSummaryCounts {
        let open = listed.filter { $0.status == .open }
        let leaks = open.filter { $0.kind.isLeak }
        let history = leaks.filter { $0.kind == .gitHistory }
        return ScanSummaryCounts(
            keysFound: Set(open.map(\.fingerprint)).count,
            leakedCopies: leaks.reduce(0) { $0 + $1.count },
            copiesInGitHistory: history.reduce(0) { $0 + $1.count },
            pushedCopies: history.filter { $0.git?.pushedTo != nil }.reduce(0) { $0 + $1.count })
    }

    public struct Line: Equatable, Sendable {
        public let value: Int
        public let label: String
    }

    /// The rows of the summary, as the image shows them.
    public var lines: [Line] {
        [
            Line(value: keysFound, label: keysFound == 1 ? "key found" : "keys found"),
            Line(value: leakedCopies, label: leakedCopies == 1 ? "leaked copy" : "leaked copies"),
            Line(value: copiesInGitHistory, label: copiesInGitHistory == 1 ? "copy in git history" : "copies in git history"),
            Line(value: pushedCopies, label: "pushed"),
            Line(value: notPushedCopies, label: "not pushed"),
        ]
    }

    public static let headline = "AgentSafe scanned my Mac"
    public static let footer = "Counts only. No keys, paths or names. safeagent.live"

    /// The text put on the clipboard next to the image.
    public var text: String {
        let rows = lines
        return [
            "\(Self.headline):",
            "\(rows[0].value) \(rows[0].label)",
            "\(rows[1].value) \(rows[1].label)",
            "\(rows[2].value) \(rows[2].label) (\(pushedCopies) pushed, \(notPushedCopies) not pushed)",
            Self.footer,
        ].joined(separator: "\n")
    }
}

// MARK: - The upgrade line after a scan

/// The one upgrade prompt, built from the scan that was just run: "N leaked copies in M
/// files". It counts exactly what "Remove all local copies" would remove (open copies in
/// agent transcripts and shell history that can be edited as text), so the promise in the
/// sentence is the one the button keeps.
public struct UpgradeOffer: Equatable, Sendable {
    public let copies: Int
    public let files: Int

    public init(copies: Int, files: Int) { self.copies = copies; self.files = files }

    public static func compute(listed: [Finding]) -> UpgradeOffer {
        let removable = listed.filter { $0.status == .open && $0.kind.isRecord && $0.canScrub && $0.localCopyRemovedAt == nil }
        return UpgradeOffer(copies: removable.reduce(0) { $0 + $1.count }, files: Set(removable.map(\.path)).count)
    }

    public var headline: String {
        "\(copies) leaked \(copies == 1 ? "copy" : "copies") in \(files) \(files == 1 ? "file" : "files")."
    }

    public static let pitch = "See every location and remove them in one click."

    /// Whether to show the prompt after a scan finishes.
    ///
    /// - Parameters:
    ///   - userStarted: the user pressed Scan (not the catch-up scan at launch).
    ///   - licensed: a licence is active.
    ///   - dismissedAt: the copy count showing when the user last chose "Not now", if ever.
    public static func shouldShow(_ offer: UpgradeOffer, userStarted: Bool, licensed: Bool, dismissedAt: Int?) -> Bool {
        // TODO(Mees): this rule decides when a free user sees the upgrade line. The brief:
        // one prompt right after a scan with findings, no nag screens. The default below
        // shows it after scans the user started, and once dismissed, only again when the
        // scan found more copies than were showing at the time. Change it if you want it
        // quieter (never again after "Not now") or louder (every manual scan).
        guard userStarted, !licensed, offer.copies > 0 else { return false }
        guard let dismissedAt else { return true }
        return offer.copies > dismissedAt
    }
}

// MARK: - Team scan report

/// The scan report a Team licence exports from each Mac: totals, then every leaked key
/// with where each copy is. Never a key, and never a preview of one: a key is named by
/// its service and the variable it was assigned to.
public enum TeamScanReport {
    public struct Context: Sendable {
        public let generated: Date
        public let appVersion: String
        /// How a path is shown: the app passes one that writes the home folder as `~`.
        public let displayPath: @Sendable (String) -> String

        public init(generated: Date, appVersion: String, displayPath: @escaping @Sendable (String) -> String) {
            self.generated = generated; self.appVersion = appVersion; self.displayPath = displayPath
        }
    }

    public static func markdown(entries: [ChecklistEntry], listed: [Finding], context: Context) -> String {
        let counts = ScanSummaryCounts.compute(listed: listed)
        let open = entries.filter(\.isOpen)
        let envKeys = Set(listed.filter { $0.status == .open && !$0.kind.isLeak }.map(\.fingerprint)).subtracting(open.map(\.fingerprint)).count
        let leakFiles = Set(listed.filter { $0.status == .open && $0.kind.isLeak }.map { $0.git.map { "\($0.repository)/\($0.pathInRepository)" } ?? $0.path }).count
        let date = DateFormatter.localizedString(from: context.generated, dateStyle: .medium, timeStyle: .short)

        var out: [String] = [
            "# AgentSafe scan report",
            "",
            "Scanned \(date) · AgentSafe \(context.appVersion)",
            "Key values are never in this report: each key is named by its service and, where known, the variable it was in.",
            "",
            "## Totals",
            "",
            "- Leaked keys: \(open.count)",
            "- Leaked copies: \(counts.leakedCopies), in \(leakFiles) \(leakFiles == 1 ? "file" : "files")",
            "- In git history: \(counts.copiesInGitHistory) \(counts.copiesInGitHistory == 1 ? "copy" : "copies") (\(counts.pushedCopies) pushed, \(counts.notPushedCopies) not pushed)",
            "- Other keys only in .env and credential files: \(envKeys)",
        ]
        if open.isEmpty {
            out += ["", "No open leaked keys. Detection is by known key formats and .env variable names; a clean result is good news, not proof."]
        }
        for (index, entry) in open.enumerated() {
            let first = entry.findings[0]
            let names = Set(entry.findings.compactMap(\.name)).sorted()
            let title = "\(first.service)" + (names.isEmpty ? "" : " (\(names.joined(separator: ", ")))")
            out += ["", "## \(index + 1). \(title) · \(entry.severity.label)\(entry.pushed ? " · pushed" : "")", ""]
            for finding in entry.findings where finding.status == .open {
                out.append("- " + place(finding, context))
            }
        }
        out += ["", "---", "Made on this Mac by AgentSafe, which has no network access. Rotating a key is the fix; removing a copy is clean-up."]
        return out.joined(separator: "\n") + "\n"
    }

    static func place(_ finding: Finding, _ context: Context) -> String {
        if let git = finding.git {
            let pushed = git.pushedTo.map { "pushed to \($0)" } ?? "not pushed"
            let versions = finding.count == 1 ? "1 version" : "\(finding.count) versions"
            return "Git history: \(context.displayPath(git.repository)), \(git.pathInRepository) (\(versions), \(pushed)\(git.inHead ? ", still committed" : ""))"
        }
        let copies = finding.count == 1 ? "" : ", \(finding.count) copies"
        let removed = finding.localCopyRemovedAt == nil ? "" : ", local copy removed"
        return "\(finding.sourceLabel): \(context.displayPath(finding.path)), line \(finding.line)\(copies)\(removed)"
    }
}
