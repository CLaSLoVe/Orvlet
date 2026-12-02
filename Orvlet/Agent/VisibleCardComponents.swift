import Foundation
import CoreFoundation

/// A local receipt ties the Decision answer to the saved artifact and the display it described.
struct VisibleCardComponents: Equatable {
    let artifactID: UUID
    let revision: Int
    let components: [[String: String]]
}

@MainActor
extension AgentController {
    func reviewVisibleComponents(_ ids: [UUID], request: String) async -> [UUID: VisibleCardComponents] {
        let settings = model.settings
        guard settings.useFast, Date() >= model.fastTriageRetryAfter,
              !model.isLiveTest || CommandLine.arguments.contains("--allow-live-services"),
              settings.decisionAPI.allowsBackground(settings.fast) else { return [:] }
        return await reviewVisibleComponents(ids, request: request) { state, questions in
            guard let key = try? await SecretStore.loadAvailable(settings.fastKeyAccount), !key.isEmpty else { return [:] }
            return try await DecisionClient.judge(endpoint: settings.fast, api: settings.decisionAPI, key: key,
                state: state, questions: questions, timeout: 1.2)
        }
    }

    func reviewVisibleComponents(_ ids: [UUID], request: String,
        judge: ([String: Any], [String: String]) async throws -> [String: Double]) async -> [UUID: VisibleCardComponents] {
        guard !Task.isCancelled, JevRequestTriage.eligible(request) else { return [:] }
        let candidates = ids.compactMap { id in visibleComponents(id, request: request).map { (id, $0) } }
        guard !candidates.isEmpty else { return [:] }
        let handles = candidates.indices.map { "display_" + String($0) }
        let displays = Dictionary(uniqueKeysWithValues: zip(handles, candidates.map { $0.1.components }))
        let state: [String: Any] = ["request": request, "alreadyVisible": displays]
        let chinese = request.range(of: #"[\p{Han}]"#, options: .regularExpression) != nil
        let questions = Dictionary(uniqueKeysWithValues: handles.map { handle in
            let question = chinese
                ? "已选卡片 \(handle) 展开时已显示的图表，是否完整符合这次对该卡片的要求？图表类型、指标和横轴均吻合即可。未来默认设置另行处理。还有任何改动或证据不足则否。"
                : "Does the verified display on selected card \(handle) already satisfy the entire requested display change, including the metric and axes? Ignore saving a future default. Answer false for additional changes or missing evidence."
            return (handle, question)
        })
        let start = Date()
        let scores = (try? await judge(state, questions)) ?? [:]
        guard !Task.isCancelled else { return [:] }
        var accepted: [UUID: VisibleCardComponents] = [:]
        for (index, candidate) in candidates.enumerated() {
            if let score = scores["display_\(index)"], (JevRequestTriage.acceptanceThreshold...1).contains(score) {
                accepted[candidate.0] = candidate.1
            }
        }
        var diagnostics: [String: Any] = ["cardCount": candidates.count, "matchedCount": accepted.count,
            "seconds": Date().timeIntervalSince(start)]
        #if DEBUG
        diagnostics["confidence"] = scores.values.max()
        #endif
        Diagnostics.record("scoped_edit_decision", diagnostics)
        return accepted
    }

    func visibleComponents(_ id: UUID, request: String) -> VisibleCardComponents? {
        guard let view = model.work.view(id), view.layout == .single, !view.hidden, view.closed != true, view.resourceOnly != true,
              view.markup == nil, view.draftInputs == nil, view.inputIssue == nil,
              let item = model.work.artifact(view.selected), item.issue == nil, item.native == nil,
              model.work.design(item.id)?.markup == nil,
              let card = model.sideTasks.first(where: { $0.id == id }), !card.hidden, card.dataIssue == nil, card.interfaceIssue == nil,
              let spec = card.taskSurface?.apiData, spec.customLayout != true, let blocks = spec.visuals, !blocks.isEmpty,
              let data = item.evidence, let json = try? JSONSerialization.jsonObject(with: data),
              let standard = try? spec.surface(title: item.title, state: item.values),
              card.presentation.hasSameDesign(as: standard.markup) else { return nil }
        let shown = card.expandedDisplayState
        let primary = spec.displayRows.first { $0.key == spec.card?.primaryKey }
        var components: [[String: String]] = []
        for block in blocks {
            guard let html = try? CardVisual.markup([block]), card.presentation.html.contains(html) else { continue }
            var columns: [[Any]] = []
            var facts = ["component": block.kind == .line ? "line chart" : "table", "location": "expanded card"]
            for (index, col) in block.columns.enumerated() {
                guard let field = spec.fields.first(where: { $0.key == col.key }), let itemPath = field.itemPointer,
                      let path = try? spec.expandedPointer(field.pointer),
                      let verified = try? APIDataService.column(APIDataSpec.value(path, in: json), pointer: itemPath, index: index),
                      shown[col.key] == verified,
                      let cells = try? JSONSerialization.jsonObject(with: Data(verified.utf8)) as? [Any] else { break }
                columns.append(cells)
                let axis = block.kind == .line ? (index == 0 ? "xAxis" : "yAxis") : "column_\(index)"
                facts[axis] = Self.shareableAxis(col.label, request: request)
                if let primary, !field.label.isEmpty, primary.label.caseInsensitiveCompare(field.label) == .orderedSame {
                    facts[axis + "Role"] = "card's primary measurement"
                }
            }
            guard columns.count == block.columns.count, let count = columns.first?.count, count >= 2,
                  columns.allSatisfy({ $0.count == count && !$0.contains(where: { $0 is NSNull }) }) else { continue }
            if block.kind == .line {
                guard columns.count == 2 else { continue }
                func numbers(_ cells: [Any]) -> [Double] {
                    cells.compactMap { value in
                        if let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() { return nil }
                        return APIDataSpec.scalar(value).flatMap(Double.init)
                    }.filter(\.isFinite)
                }
                let xs = numbers(columns[0]), ys = numbers(columns[1])
                guard xs.count == count, ys.count == count, zip(xs, xs.dropFirst()).allSatisfy(<),
                      let low = ys.min(), let high = ys.max(), (high - low).isFinite,
                      (xs[count - 1] - xs[0]).isFinite else { continue }
                if ["unixSeconds", "unixMilliseconds"].contains(block.xFormat) { facts["coordinate"] = "time" }
                let deltas = zip(xs, xs.dropFirst()).map { $1 - $0 }
                if let step = deltas.first, deltas.allSatisfy({ $0 == step }) {
                    if (block.xFormat == "unixSeconds" && step == 3600) || (block.xFormat == "unixMilliseconds" && step == 3_600_000)
                        || ((block.xFormat == nil || block.xFormat == "number") && ["hour", "hours", "小时"].contains(facts["xAxis"]) && step == 1) {
                        facts["spacing"] = "hourly"
                    }
                }
            }
            if let primary { facts["primaryMetric"] = Self.shareableAxis(primary.label, request: request) }
            facts["observations"] = String(count)
            components.append(facts)
        }
        return components.isEmpty ? nil : VisibleCardComponents(artifactID: item.id, revision: item.revision, components: components)
    }

    // Never transmit user-defined labels or provider paths. The only new words disclosed
    // are this closed vocabulary of axis metadata. An unknown label stays undisclosed.
    private static func shareableAxis(_ label: String, request: String) -> String? {
        let terms = label.lowercased().split { !$0.isLetter }.map(String.init)
        let currency = label.split(whereSeparator: { !$0.isLetter }).last.map(String.init)
        // Preserve only standardized currency codes when the label explicitly uses one.
        let unit = currency.flatMap { Locale.commonISOCurrencyCodes.contains($0) ? $0.lowercased() : nil }
        guard !terms.isEmpty, terms.count <= 6,
              terms.allSatisfy({ axisVocabulary.contains($0) || $0 == unit || request.localizedCaseInsensitiveContains($0) }) else { return nil }
        return terms.joined(separator: " ")
    }

    private static let axisVocabulary = Set("""
        time date timestamp minute minutes hour hours hourly day days daily week weeks month months year years trading
        reading measurement temperature count total amount quantity price share closing close high low average
        minimum maximum volume distance duration rate percent percentage
        """.split(whereSeparator: \.isWhitespace).map(String.init))
}
