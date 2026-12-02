#if DEBUG
    import SwiftUI
    import Vision

    @MainActor
    enum TaskHistoryCheck {
        static func background() async {
            var checks: [String] = []
            let report = URL(fileURLWithPath: "/tmp/orvlet-task-history-checks.json")
            do {
                try await checkHistoryPanel(&checks)
                try JSONSerialization.data(withJSONObject: ["ok": true, "checks": checks]).write(to: report)
                exit(0)
            } catch {
                try? JSONSerialization.data(withJSONObject: ["ok": false, "checks": checks, "error": error.localizedDescription]).write(to: report)
                exit(1)
            }
        }

        private static func checkHistoryPanel(_ checks: inout [String]) async throws {
            let suite = "orvlet-history-panel-" + UUID().uuidString
            let defaults = UserDefaults(suiteName: suite)!
            defer { defaults.removePersistentDomain(forName: suite) }
            let model = AppModel(defaults: defaults)
            model.settings.autoAdapt = false
            model.settings.allowAgents = false
            model.settings.reduceMotion = true
            model.settings.appearance = .light
            defer { model.taskClock?.invalidate(); model.taskRuntime.stopAll() }

            let tea = try model.startTimer(seconds: 600, title: "Tea")
            let item = SideTask(kind: .workspace, title: "壁上观")
            model.sideTasks.append(item)
            let request = UUID()
            model.appendMessage("播放《壁上观》。", isUser: true, taskID: item.id, requestID: request)
            model.appendMessage("正在播放《壁上观》。", isUser: false, taskID: item.id, requestID: request)
            model.reportTaskIssue(item.id, source: .browser, detail: "The background browser disconnected. Reload to reconnect.")
            model.reportTaskIssue(item.id, source: .interface, detail: "The data couldn’t be read because it isn’t in the correct format.")
            model.requestProgress[request] = ["Finding playback…", "Starting music…"]
            model.openTaskConversation(item.id)
            let focus = BackgroundFocusCheck()
            let panel = NSPanel(contentRect: NSRect(x: -18000, y: -18000, width: 440, height: model.commandWindowHeight),
                styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            let host = NSHostingView(rootView: CommandWindowView(model: model))
            host.sizingOptions = []
            panel.contentView = host
            panel.orderBack(nil)
            defer { panel.orderOut(nil) }
            func settle() async throws {
                panel.setContentSize(NSSize(width: 440, height: model.commandWindowHeight))
                try await Task.sleep(for: .milliseconds(180))
                host.layoutSubtreeIfNeeded()
            }
            // Locate controls in the rendered panel without activating it or requesting Accessibility access.
            func textFrame(_ label: String) throws -> NSRect {
                guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { throw AppError.message("Missing panel bitmap") }
                host.cacheDisplay(in: host.bounds, to: bitmap)
                guard let image = bitmap.cgImage else { throw AppError.message("Missing panel image") }
                let ocr = VNRecognizeTextRequest()
                ocr.recognitionLanguages = ["en-US"]
                ocr.usesLanguageCorrection = false
                try VNImageRequestHandler(cgImage: image).perform([ocr])
                guard let result = ocr.results?.first(where: { observation in
                    let line = observation.topCandidates(1).first?.string ?? ""
                    return line == label || (label == "Task activity" && line.hasSuffix(label))
                }) else { throw AppError.message("Panel does not show " + label) }
                return VNImageRectForNormalizedRect(result.boundingBox, Int(host.bounds.width), Int(host.bounds.height))
            }
            func press(_ label: String, offset: CGFloat = 0) async throws {
                let frame = try textFrame(label)
                let point = NSPoint(x: frame.midX + offset, y: frame.midY)
                for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
                    let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber,
                        context: nil, eventNumber: 1, clickCount: 1, pressure: 1)!
                    panel.sendEvent(event)
                }
                try await settle()
            }
            try await settle()
            try await SideScreenCheck.snapshot(panel, path: "/tmp/orvlet-history-thread-light.png")
            model.settings.appearance = .dark
            try await settle()
            try await SideScreenCheck.snapshot(panel, path: "/tmp/orvlet-history-thread-dark.png")
            try StateMachineCheck.require(model.taskHistoryItems.first { $0.id == item.id }?.preview == "正在播放《壁上观》。",
                "History previews the reply when later system issues arrive", &checks)
            try await press("Task activity")
            try StateMachineCheck.require((try? textFrame("Finding playback…")) != nil || (try? textFrame("Finding playback...")) != nil,
                "The activity disclosure opens from the rendered conversation", &checks)
            try await press("Task activity")
            try await press("esc", offset: -53)
            try await press("Cancel")
            try StateMachineCheck.require(model.visibleConversation.count == 4, "Cancelling keeps the task and its full conversation", &checks)
            try await press("esc", offset: -53)
            try await press("Delete")
            try StateMachineCheck.require(model.conversationTaskID == nil && model.taskHistoryItems.map(\.id) == [tea],
                "Confirming the thread trash removes only that card and thread and returns to History", &checks)

            let artifact = model.work.view(tea)!.selected
            let other = UUID()
            _ = try model.presentWork([artifact], layout: .single, title: "Tea", destination: other)
            await model.deleteHistoryTasks([tea])
            try StateMachineCheck.require(model.listedTasks.map(\.id) == [other] && model.taskHistoryItems.map(\.id) == [other]
                && !model.restoreHistoryTask(tea) && model.timerEntries.first?.deadline != nil,
                "Deleting a timer's original view preserves the other view's live countdown", &checks)
            model.closeTask(other)
            model.openTaskHistory()
            model.settings.appearance = .light
            try await settle()
            try await SideScreenCheck.snapshot(panel, path: "/tmp/orvlet-history-task-list.png")
            try await press("esc", offset: -53)
            let keep = SideTask(kind: .calendar, title: "Design review")
            model.sideTasks.append(keep)
            model.persistSideTasks()
            try await press("Delete")
            let restored = AppModel(defaults: defaults)
            restored.loadSideTasks()
            defer { restored.taskClock?.invalidate(); restored.taskRuntime.stopAll() }
            try StateMachineCheck.require(restored.taskHistoryItems.map(\.id) == [keep.id] && restored.listedTasks.map(\.id) == [keep.id]
                && restored.work.artifact(artifact) == nil && restored.work.view(other) == nil && restored.work.view(tea) == nil
                && restored.messages.isEmpty && !restored.restoreHistoryTask(item.id),
                "Bulk deletion includes a closed, message-free task, survives restart and keeps a task added after confirmation opened", &checks)
            var page = SideTask(kind: .web, title: "Reading list")
            page.sourceURL = "https://example.org/reading"
            restored.sideTasks.append(page)
            restored.persistSideTasks()
            restored.sessions.put(SavedSession(url: page.sourceURL!, title: page.title))
            let goal = UUID(), attempt = UUID()
            restored.work.begin(goalID: goal, runID: attempt, request: "Summarize this reading")
            let intermediate = restored.work.retain(title: "Notes", values: ["count": "2"], definition: WorkDefinition(),
                design: WorkDesign(), goalID: goal)
            restored.work.finish(goalID: goal, runID: attempt, status: .completed, taskID: page.id)
            let run = RequestRun(model: restored)
            restored.commandRuns.append(run)
            RequestRun.$current.withValue(run) {
                restored.beginAmbientRequest("Continue reading", taskID: page.id)
                run.job = Task {
                    try? await Task.sleep(for: .seconds(60))
                    restored.commandRuns.removeAll { $0 === run }
                    run.context = nil
                    run.job = nil
                }
            }
            await restored.deleteHistoryTasks([page.id])
            let resumed = AppModel(defaults: defaults)
            resumed.loadSideTasks()
            defer { resumed.taskClock?.invalidate(); resumed.taskRuntime.stopAll() }
            if let session = resumed.sessions.entries.first { resumed.restoreSessionOnLaunch(session) }
            try StateMachineCheck.require(run.stopping && resumed.work.artifact(intermediate) == nil
                && resumed.work.snapshot.goals[goal] == nil && resumed.work.snapshot.attempts[attempt] == nil
                && resumed.taskHistoryItems.map(\.id) == [keep.id],
                "Deletion waits for the task's request to stop, clears its retained work and prevents a legacy resume point from reopening it", &checks)
            defaults.set([keep.id.uuidString], forKey: "pendingTaskDeletion.v1")
            let interrupted = AppModel(defaults: defaults)
            interrupted.loadSideTasks()
            try StateMachineCheck.require(interrupted.listedTasks.isEmpty && interrupted.taskHistoryItems.isEmpty
                && defaults.object(forKey: "pendingTaskDeletion.v1") == nil,
                "An interrupted deletion finishes before saved cards migrate on launch", &checks)
            try StateMachineCheck.require(!focus.tookFocus, "History interactions leave desktop focus alone", &checks)
        }

        static func run(_ model: AppModel, delegate: AppDelegate) async {
            model.isLiveTest = true
            model.persistHistory = false
            model.settings.autoAdapt = false
            model.settings.appearance = .light
            model.settings.reduceMotion = true
            model.archivedTaskHistory = []
            model.sideTasks = []
            model.messages = []
            var checks: [String] = []
            func check(_ condition: Bool, _ text: String) throws {
                guard condition else { throw AppError.message(text) }
                checks.append(text)
            }
            func settle() async throws {
                delegate.resizeCommandPanel()
                delegate.commandPanel?.resignKey()
                try await Task.sleep(for: .milliseconds(400))
            }
            let suite = "orvlet-history-" + UUID().uuidString
            let defaults = UserDefaults(suiteName: suite)!
            defer { defaults.removePersistentDomain(forName: suite) }
            do {
                let clock = SideTask(kind: .workspace, title: "Beijing clock")
                let music = SideTask(kind: .workspace, title: "Dream Funk")
                model.sideTasks = [clock, music]
                model.appendMessage("给个北京时间时钟", isUser: true, taskID: clock.id)
                model.appendMessage("北京时间正在持续更新。", isUser: false, taskID: clock.id)
                model.appendMessage("播放 dream funk", isUser: true, taskID: music.id)
                model.appendMessage("音乐已开始播放。", isUser: false, taskID: music.id)
                model.openTaskHistory()
                try await settle()
                try check(
                    model.visibleConversation.isEmpty && model.taskHistoryItems.count == 2,
                    "History opens a task index without interleaving messages")
                guard let panel = delegate.commandPanel else { throw AppError.message("History window missing") }
                try await SideScreenCheck.snapshot(panel, path: "/tmp/orvlet-task-history-index.png")
                model.openTaskConversation(clock.id)
                model.command = "保留秒数"
                try await settle()
                try check(
                    model.visibleConversation.count == 2
                        && model.visibleConversation.allSatisfy { $0.taskID == clock.id },
                    "Opening a card shows only its own conversation")
                model.selectTask(music.id, expanded: false)
                try check(
                    model.conversationTaskID == clock.id,
                    "Selecting another card does not retarget the open conversation")
                model.openTaskConversation(music.id)
                model.command = "换一首"
                model.openTaskConversation(clock.id)
                try await settle()
                try check(model.command == "保留秒数", "Drafts remain with their own tasks")
                model.command = ""
                try await settle()
                try await SideScreenCheck.snapshot(panel, path: "/tmp/orvlet-task-history-conversation.png")
                model.settings.appearance = .dark
                try await settle()
                try await SideScreenCheck.snapshot(panel, path: "/tmp/orvlet-task-history-dark.png")
                model.settings.appearance = .light
                model.openTaskConversation(music.id)
                model.beginAmbientRequest("改成24小时制", taskID: clock.id)
                model.deliverReply("时钟已改成24小时制。")
                try check(
                    model.messages.last?.taskID == clock.id
                        && model.visibleConversation.allSatisfy { $0.taskID == music.id }
                        && model.feedback?.taskID == clock.id,
                    "A background reply keeps its owner while another conversation is open")
                model.finishAmbientRequest()
                model.dismissFeedback()
                model.dismissTask(clock.id)
                model.openTaskHistory()
                try check(
                    model.taskHistoryItems.first(where: { $0.id == clock.id })?.state == "Hidden",
                    "Hidden cards remain in task history")
                model.closeTask(clock.id)
                try check(
                    model.taskHistoryItems.first(where: { $0.id == clock.id })?.state == "Closed"
                        && model.messages.contains { $0.taskID == clock.id },
                    "Closing a card keeps its conversation and restorable state")
                defaults.set(try JSONEncoder().encode(model.archivedTaskHistory), forKey: "taskHistory.v1")
                defaults.set(try JSONEncoder().encode(model.messages), forKey: "conversation.v1")
                let restored = AppModel(defaults: defaults)
                restored.settings.autoAdapt = false
                restored.openTaskConversation(clock.id)
                try check(
                    restored.visibleConversation.count == 3 && restored.restoreHistoryTask(clock.id, showCard: false),
                    "A new model instance restores a closed task and its own conversation")
                restored.command = "Discard this task's draft"
                await restored.deleteHistoryTasks([clock.id])
                try check(
                    restored.conversationDrafts[clock.id] == nil, "Deleting the open task also discards its draft")
                let reread = AppModel(defaults: defaults)
                try check(
                    !reread.taskHistoryItems.contains { $0.id == clock.id }
                        && reread.messages.contains { $0.taskID == music.id },
                    "Deleting one task's history persists and leaves other conversations intact")
                let legacy = [
                    ChatMessage(text: "Old request A", isUser: true), ChatMessage(text: "Answer A", isUser: false),
                    ChatMessage(text: "Old request B", isUser: true), ChatMessage(text: "Answer B", isUser: false),
                ]
                defaults.set(try JSONEncoder().encode(legacy), forKey: "conversation.v1")
                let migrated = AppModel(defaults: defaults)
                try check(
                    Set(migrated.messages.compactMap(\.taskID)).count == 2
                        && migrated.messages[0].taskID == migrated.messages[1].taskID,
                    "Unattributed old requests migrate into separate conversations")
                model.busy = true
                let musicRun = RequestRun(model: model)
                model.commandRuns.append(musicRun)
                model.beginAmbientRequest("Background music", taskID: music.id)
                model.agent.interpretationOverride = { _ in RequestIntent(kind: .general) }
                var independentID: UUID?
                model.agent.completionOverride = { _ in
                    independentID = model.requestCardID
                    return ["tool_calls": [RequestStep(tool: "finish", arguments: JSONText.encode(["outcome": "answer", "reply": "Independent task"])).call]]
                }
                model.selectChat(true)
                model.command = "Create an independent calculator"
                model.sendCommand()
                for _ in 0..<100 where independentID == nil || model.commandRuns.count > 1 {
                    try await Task.sleep(for: .milliseconds(30))
                }
                try check(independentID != nil && independentID != music.id && musicRun.context?.owner?.id == music.id
                    && model.queuedTaskRequests.isEmpty, "An independent task runs without steering the conversation already open")
                model.agent.interpretationOverride = nil
                model.agent.completionOverride = nil
                model.busy = false
                model.finishAmbientRequest()
                model.commandRuns.removeAll { $0 === musicRun }
                let requestID = UUID()
                let failedID = UUID()
                let failedMessage = model.appendMessage("A request that fails", isUser: true, taskID: failedID)
                model.beginAmbientRequest("A request that fails", messageID: failedMessage)
                model.failAmbientRequest("Source unavailable")
                model.deliverReply("Source unavailable", kind: .failure)
                try check(
                    model.messages.last?.taskID == failedID && model.messages.last?.text == "Source unavailable"
                        && model.feedback?.taskID != failedID && !model.reminders.contains { $0.owner == failedID },
                    "A failed preparation keeps the request, error and card in one conversation")
                model.finishAmbientRequest()
                model.dismissFeedback()
                model.openTaskConversation(failedID)
                model.beginAmbientRequest("Retry the same task", taskID: failedID)
                model.adoptRequestTask(.workspace(requestID))
                try check(
                    model.conversationTaskID == requestID && model.messages.filter { $0.taskID == requestID }.count == 2
                        && !model.taskHistoryItems.contains { $0.id == failedID },
                    "Resolving a retried task transfers its entire conversation without leaving an orphan history entry"
                )
                model.finishAmbientRequest()
                let retainedID = UUID()
                let noisyID = UUID()
                model.messages =
                    [ChatMessage(taskID: retainedID, text: "Keep this other task", isUser: true)]
                    + (0..<510).map { ChatMessage(taskID: noisyID, text: "Message \($0)", isUser: true) }
                model.appendMessage("Newest", isUser: false, taskID: noisyID)
                try check(
                    model.messages.contains { $0.taskID == retainedID }
                        && model.messages.filter { $0.taskID == noisyID }.count == 500,
                    "One busy conversation cannot evict another task's history")
                model.messages = [
                    ChatMessage(taskID: music.id, text: "播放 dream funk", isUser: true),
                    ChatMessage(taskID: music.id, text: "音乐已开始播放。", isUser: false),
                    ChatMessage(taskID: clock.id, text: "给个北京时间时钟", isUser: true),
                ]
                model.openTaskHistory()
                try await settle()
                try await SideScreenCheck.snapshot(panel, path: "/tmp/orvlet-task-history-closed.png")
                let runtimeID = UUID()
                let surface = TaskSurface(
                    title: "Elapsed",
                    markup: CardMarkup(
                        html: "<span data-bind='elapsed'></span>", compactHTML: "<span data-bind='elapsed'></span>",
                        css: ""), fields: [], actions: [], state: [:],
                    runtime: TaskRuntimeSpec(sources: [TaskDataSource(key: "elapsed", kind: .elapsed, format: .seconds)]
                    ))
                model.publishTaskSurface(try surface.validated(), id: runtimeID)
                try await model.taskRuntime.verify(model.work.view(runtimeID)?.selected ?? runtimeID)
                model.closeTask(runtimeID)
                try check(model.restoreHistoryTask(runtimeID), "A closed running tool can be restored from History")
                try await model.taskRuntime.verify(model.work.view(runtimeID)?.selected ?? runtimeID)
                try check(
                    model.sideTasks.first(where: { $0.id == runtimeID })?.runtimeState?.phase == .running,
                    "Restoring a running local tool resumes its data engine")
                model.openTaskConversation(runtimeID)
                model.selectedTaskID = music.id
                model.agent.completionOverride = { _ in
                    ["tool_calls": [RequestStep(tool: "control_task", arguments: JSONText.encode(["operation": "pause", "complete": true])).call]]
                }
                model.command = "暂停"
                model.sendCommand()
                for _ in 0..<100 where model.busy { try await Task.sleep(for: .milliseconds(25)) }
                try check(
                    model.sideTasks.first(where: { $0.id == runtimeID })?.runtimeState?.phase == .paused
                        && model.messages.last?.taskID == runtimeID,
                    "A local control in a task conversation targets that task even when another card is selected")
                model.closeTask(runtimeID)
                _ = model.restoreHistoryTask(runtimeID)
                try check(
                    model.sideTasks.first(where: { $0.id == runtimeID })?.runtimeState?.phase == .paused,
                    "A tool paused before closing stays paused when restored")
                model.closeTask(runtimeID)
                model.openTaskConversation(runtimeID)
                model.agent.completionOverride = { _ in
                    ["tool_calls": [RequestStep(tool: "control_task", arguments: JSONText.encode(["operation": "resume", "complete": true])).call]]
                }
                model.command = "继续"
                model.sendCommand()
                for _ in 0..<100 where model.busy { try await Task.sleep(for: .milliseconds(25)) }
                try check(
                    model.sideTasks.first(where: { $0.id == runtimeID })?.runtimeState?.phase == .running
                        && model.visibleConversation.contains { $0.text == "暂停" }
                        && model.visibleConversation.last(where: { $0.isUser })?.text == "继续",
                    "Continuing a removed task restores it from history with its messages and local controls intact")
                let result: [String: Any] = ["ok": true, "checks": checks]
                try JSONSerialization.data(withJSONObject: result, options: .prettyPrinted).write(
                    to: URL(fileURLWithPath: "/tmp/orvlet-task-history-checks.json"))
                model.taskRuntime.stopAll()
                if CommandLine.arguments.contains("--keep-open") {
                    model.selectChat(false)
                    model.pinned = true
                    model.taskShelfVisible = true
                    model.onShow?()
                    return
                }
                exit(0)
            } catch {
                try? JSONSerialization.data(
                    withJSONObject: ["ok": false, "checks": checks, "error": error.localizedDescription],
                    options: .prettyPrinted
                ).write(to: URL(fileURLWithPath: "/tmp/orvlet-task-history-checks.json"))
                exit(1)
            }
        }
    }
#endif
