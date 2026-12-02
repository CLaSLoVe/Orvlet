import SwiftUI

struct TaskConversationHistoryView: View {
    @ObservedObject var model: AppModel
    var requestDeletion: ((TaskHistoryItem) -> Void)?

    var body: some View {
        if let id = model.conversationTaskID {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    Button { model.openTaskHistory() } label: {
                        Image(systemName: "chevron.left").frame(width: 24, height: 28)
                    }
                    .help("All task history").accessibilityLabel("All task history")
                    Text(model.conversationTitle)
                        .font(.system(size: 15, weight: .semibold, design: .rounded))
                        .foregroundStyle(.primary).lineLimit(1)
                    Spacer(minLength: 4)
                    Button { _ = model.restoreHistoryTask(id) } label: {
                        Image(systemName: "arrow.up.forward.square").frame(width: 26, height: 28)
                    }
                    .help("Open task card").accessibilityLabel("Open task card")
                }
                .buttonStyle(.plain).foregroundStyle(.secondary)
                .padding(.horizontal, 14).padding(.vertical, 8)
                Divider().opacity(0.35)
                TaskTranscript(model: model, taskID: id).id(id)
            }
        } else {
            let items = model.taskHistoryItems
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if items.isEmpty {
                        Text("No tasks in history").font(.system(size: 13)).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity).padding(.vertical, 40)
                    }
                    ForEach(items) { item in
                        Button { model.openTaskConversation(item.id) } label: {
                            HStack(spacing: 12) {
                                CalmGlyph(symbol: item.symbol, accent: model.accent)
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack(alignment: .firstTextBaseline) {
                                        Text(item.title).font(.system(size: 13, weight: .semibold, design: .rounded)).lineLimit(1)
                                        Spacer(minLength: 6)
                                        Text(item.state).font(.system(size: 10)).foregroundStyle(.secondary)
                                    }
                                    Text(verbatim: item.preview).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(1)
                                }
                            }
                            .padding(.vertical, 9).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityLabel("Conversation: " + item.title)
                        .contextMenu {
                            if let requestDeletion {
                                Button("Delete task…", role: .destructive) { requestDeletion(item) }
                            }
                        }
                        if item.id != items.last?.id { Divider().opacity(0.35).padding(.leading, 32) }
                    }
                }.padding(.horizontal, 20).padding(.vertical, 4)
            }
        }
    }
}

private struct TaskTranscript: View {
    @ObservedObject var model: AppModel
    let taskID: UUID
    @State private var expanded = false
    @State private var nearEnd = true

    var body: some View {
        let messages = model.visibleConversation
        let dialogue = messages.filter { $0.issueSource == nil }
        let issues = messages.filter { $0.issueSource != nil }
        let steps = model.conversationProgress
        let activity = model.conversationActivity
        let draft = model.runOwning(taskID)?.streamText ?? ""
        GeometryReader { viewport in
            ScrollViewReader { reader in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        ForEach(dialogue) { message in
                            messageRow(message.text, isUser: message.isUser).id(message.id)
                        }
                        if !draft.isEmpty { messageRow(draft, isUser: false) }
                        if dialogue.isEmpty && draft.isEmpty && issues.isEmpty && steps.isEmpty && activity == nil {
                            Text("No messages yet").font(.system(size: 13)).foregroundStyle(.secondary)
                        }
                        if !issues.isEmpty || !steps.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                Button { expanded.toggle() } label: {
                                    HStack(spacing: 7) {
                                        Image(systemName: expanded ? "chevron.down" : "chevron.right")
                                            .font(.system(size: 9, weight: .semibold)).frame(width: 10)
                                        Text(activityLabel(activity, issues: issues))
                                    }
                                    .frame(minHeight: 24).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain).accessibilityValue(expanded ? "Expanded" : "Collapsed")
                                .accessibilityIdentifier("conversation-activity")
                                if expanded {
                                    VStack(alignment: .leading, spacing: 9) {
                                        ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                                            Text(verbatim: step)
                                        }
                                        ForEach(issues) { issue in
                                            Text(verbatim: issue.text)
                                            if issue.issueResolved == true {
                                                Text("Resolved").font(.caption2)
                                            }
                                        }
                                    }
                                    .lineSpacing(3).textSelection(.enabled).padding(.leading, 17)
                                }
                            }.font(.system(size: 12)).foregroundStyle(.secondary)
                        } else if let activity {
                            Text(activity.label).font(.system(size: 12)).foregroundStyle(.secondary)
                        }
                    }
                    .padding(.horizontal, 20).padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background {
                        GeometryReader { content in
                            Color.clear.preference(key: TranscriptEnd.self, value: content.frame(in: .named("transcript")).maxY)
                        }
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .coordinateSpace(name: "transcript")
                .onPreferenceChange(TranscriptEnd.self) { nearEnd = $0 <= viewport.size.height + 40 }
                .onAppear {
                    if let last = dialogue.last, !last.isUser && draft.isEmpty {
                        reader.scrollTo(last.id, anchor: .top)
                    } else { reader.scrollTo("end", anchor: .bottom) }
                }
                .onChange(of: dialogue.last?.id) { _, _ in
                    if let last = dialogue.last, nearEnd || last.isUser {
                        if last.isUser { reader.scrollTo("end", anchor: .bottom) }
                        else { reader.scrollTo(last.id, anchor: .top) }
                    }
                }
                .onChange(of: draft) { _, _ in if nearEnd { reader.scrollTo("end", anchor: .bottom) } }
            }
        }
    }

    private func activityLabel(_ activity: TaskActivity?, issues: [ChatMessage]) -> String {
        if let issue = issues.last(where: { $0.issuePromoted == true && $0.issueResolved != true }),
            let source = issue.issueSource.flatMap(TaskIssueSource.init(rawValue:)) {
            return source.title + " needs attention"
        }
        return activity?.label ?? "Task activity"
    }

    @ViewBuilder
    private func messageRow(_ text: String, isUser: Bool) -> some View {
        if isUser {
            Text(verbatim: text).font(.system(size: 13)).lineSpacing(3).textSelection(.enabled)
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(model.accent.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                .padding(.leading, 36).frame(maxWidth: .infinity, alignment: .trailing)
                .accessibilityLabel("You, " + text)
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Text("Orvlet").font(.system(size: 11, weight: .semibold, design: .rounded)).foregroundStyle(.secondary)
                Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text))
                    .font(.system(size: 14)).lineSpacing(4).textSelection(.enabled)
                    .environment(\.openURL, OpenURLAction { url in
                        guard SessionStore.validURL(url.absoluteString) else { return .discarded }
                        model.openHandoff(url, taskID: taskID)
                        return .handled
                    })
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct TranscriptEnd: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}
