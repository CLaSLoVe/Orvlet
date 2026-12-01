import Foundation

@MainActor
extension AppModel {
    /// Playback intent belongs to the activity, independently of its site or UI generation.
    func markPlaybackTask(_ id: UUID) {
        if id == browser.id { upsertWebTask() }
        guard let i = sideTasks.firstIndex(where:{ $0.id == id && $0.kind == .web }) else { return }
        work.showView(id)
        sideTasks[i].listening = true
        sideTasks[i].prefersSource = false
        sideTasks[i].hidden = false
        if let controller = musicBrowser(id), !controller.lastState.isEmpty {
            sideTasks[i].status = mediaStatus(for: sideTasks[i], observation: controller.lastState, sourceAccessIssue: controller.sourceAccessIssue)
            receiveMusicState(id, data: controller.lastState)
        }
        persistSideTasks()
    }
    func usesMusicCard(_ task: SideTask) -> Bool {
        task.usesMusicCard && !(externalBrowser && task.id == browser.id)
    }
    func musicPlaybackIssue(_ id: UUID) -> String? {
        musicPlayback[id]?.unavailableReason ?? musicErrors[id]
    }

    func musicCardHeight(_ task: SideTask) -> Double {
        let queue = task.musicQueue?.upcoming ?? []
        return (task.musicQueue == nil ? 184 : 222) + (musicPlaybackIssue(task.id) == nil ? 0 : 34)
            + (musicQueueExpanded.contains(task.id) ? (queue.isEmpty ? 38 : Double(min(queue.count, 4)) * 42 + 8) : 0)
    }

    func receiveMusicState(_ id: UUID, data: [String: Any]) {
        guard let index = sideTasks.firstIndex(where: { $0.id == id }), sideTasks[index].isMediaTask
        else { return }
        let state = MusicPlayback(data)
        let old = musicPlayback[id]
        if state != old { musicPlayback[id] = state }
        if let raw = data["url"] as? String, let controller = musicBrowser(id), !controller.disposed, !controller.loading,
            controller.currentURL?.absoluteString == raw, !state.ad {
            if controller.tryAlternateMedia(raw, state: data) { return }
            if data["playbackFailed"] as? Bool == true {
                playbackSources.recordPlayerFailure(data)
                if musicLoading.contains(id) { controller.handledPlaybackFailure = raw }
                if controller.handledPlaybackFailure != raw, !musicLoading.contains(id), !controller.playbackSuspended, !restoringSession,
                    runOwning(id) == nil, !(busy && ownsRequest(id)), sideTasks[index].listening == true,
                    let track = recoveryTrack(sideTasks[index], url: raw) {
                    controller.handledPlaybackFailure = raw
                    startQueuedMusic(track, id: id)
                }
                return
            }

        }
        if !musicLoading.contains(id), state.ready, !state.ad, state.videoID != nil {
            var queue = sideTasks[index].musicQueue ?? MusicQueue()
            if let videoID = state.videoID, queue.current?.id != videoID {
                queue.select(MusicTrack(id: videoID, title: state.title, subtitle: state.subtitle))
            }
            queue.volume = state.volume
            queue.muted = state.muted
            queue.repeatOne = state.looping
            if sideTasks[index].musicQueue != queue { sideTasks[index].musicQueue = queue }
        }
        // Live evidence supersedes an old request failure, including a healthy
        // paused player. Do not confuse an ad, another track, or a pending request
        // with recovery of this resource.
        if state.ready, !state.ad, !musicLoading.contains(id), musicErrors[id] == nil,
            sideTasks[index].dataIssue == nil, data["url"] as? String == sideTasks[index].sourceURL,
            let source = musicBrowser(id), !source.loading, !source.disposed, source.sourceAccessIssue == nil,
            runOwning(id) == nil, !(busy && ownsRequest(id)) {
            clearPlaybackFailure(id, playing: state.playing)
        }
        if state.ended, old?.ended != true, !state.looping, !state.ad, !musicLoading.contains(id),
            let controller = musicBrowser(id), !controller.playbackSuspended,
            sideTasks[index].musicQueue?.upcoming.isEmpty == false
        {
            musicControl(id, operation: "next")
        }
    }

    func musicBrowser(_ id: UUID) -> BrowserController? { id == browser.id ? browser : parkedBrowsers[id] }

    func recoveryTrack(_ task: SideTask, url: String) -> MusicTrack? {
        guard let id = MusicTrack.videoID(url) else { return nil }
        if let current = task.musicQueue?.current, current.id == id { return current }
        return MusicTrack(id: id, title: task.title)
    }

    func enqueueMusic(_ tracks: [MusicTrack], id: UUID, next: Bool = false) throws {
        guard let i = sideTasks.firstIndex(where: { $0.id == id }), sideTasks[i].isMediaTask else {
            throw AppError.message("Open a music task before adding to its queue.")
        }
        var queue = sideTasks[i].musicQueue ?? MusicQueue()
        queue.append(tracks, next: next)
        sideTasks[i].musicQueue = queue
        persistSideTasks()
        onResize?(windowSize)
    }

    func removeQueuedMusic(_ track: String, id: UUID) {
        guard let i = sideTasks.firstIndex(where: { $0.id == id }) else { return }
        sideTasks[i].musicQueue?.upcoming.removeAll { $0.id == track }
        persistSideTasks()
        onResize?(windowSize)
    }

    func moveQueuedMusic(_ source: String, before target: String, id: UUID) {
        guard let i = sideTasks.firstIndex(where: { $0.id == id }), var queue = sideTasks[i].musicQueue,
            source != target, let from = queue.upcoming.firstIndex(where: { $0.id == source })
        else { return }
        let track = queue.upcoming.remove(at: from)
        guard let to = queue.upcoming.firstIndex(where: { $0.id == target }) else { return }
        queue.upcoming.insert(track, at: to)
        sideTasks[i].musicQueue = queue
        persistSideTasks()
    }

    /// The same operation powers native controls and checks. It always addresses the owning page.
    func performMusicControl(_ id: UUID, operation: String, value: Double? = nil, requestedAt: Date = Date()) async throws {
        try await wakeDormantSource(id, replacingMedia: ["play", "toggle", "next", "previous"].contains(operation))
        guard let task = sideTasks.first(where: { $0.id == id }), task.isMediaTask,
            let controller = musicBrowser(id), !controller.disposed
        else { throw CancellationError() }
        if operation == "next" || operation == "previous" {
            var queue = task.musicQueue ?? MusicQueue()
            let track: MusicTrack?
            if operation == "previous" {
                track = queue.back()
                if track != nil, let i = sideTasks.firstIndex(where: { $0.id == id }) {
                    sideTasks[i].musicQueue = queue
                }
            } else {
                track = queue.upcoming.first
            }
            guard let track else { throw AppError.message("No track in this direction yet.") }
            try await playMusicTrack(track, id: id, requestedAt: requestedAt)
            return
        }
        let op = operation == "toggle" ? (task.playing ? "pause" : "play") : operation
        guard ["play", "pause", "seek", "volume", "toggleMute", "loop", "unloop"].contains(op) else {
            throw AppError.message("Unsupported music control.")
        }
        if op == "play", let url = task.sourceURL, playbackSources.avoids(url) {
            guard let track = recoveryTrack(task, url: url) else { throw PlaybackSourceUnavailable() }
            try await playMusicTrack(track, id: id, requestedAt: requestedAt)
            return
        }
        let navigation = controller.navigationGeneration
        @MainActor func checkSource() throws {
            try Task.checkCancellation()
            guard musicBrowser(id) === controller, !controller.disposed, controller.navigationGeneration == navigation
            else { throw CancellationError() }
        }
        if op == "pause" || op == "play" {
            if op == "pause", busy, requestPageID == id { cancel() }
            if op == "pause" { controller.setUserPlaybackPaused(true) }
            else { try controller.authorizePlayback(requestedAt: requestedAt, origin: "direct") }
            await controller.applyPlaybackPolicy()
            try checkSource()
        }
        var input: [String: Any] = ["action": "media", "operation": op]
        if let value { input["value"] = value }
        do { _ = try await controller.action(input) }
        catch {
            try checkSource()
            if op == "play", let raw = controller.currentURL?.absoluteString, playbackSources.avoids(raw),
                let track = recoveryTrack(task, url: raw), !musicLoading.contains(id) {
                try await playMusicTrack(track, id: id, requestedAt: requestedAt)
                return
            }
            throw error
        }
        let page = try await controller.observe()
        try checkSource()
        let actual = MusicPlayback(page)
        guard actual.ready else {
            throw AppError.message(actual.unavailableReason ?? "No controllable media on this page.")
        }
        if op == "play", !actual.playing { throw AppError.message("The player has not started playback.") }
        if op == "volume", let value, abs(actual.volume - value) > 0.02 {
            throw AppError.message("The player did not accept the volume change.")
        }
        if op == "loop" || op == "unloop", actual.looping != (op == "loop") {
            throw AppError.message("The player did not accept repeat.")
        }
        if op == "pause", actual.playing { throw AppError.message("The player has not paused yet.") }
        receiveMusicState(id, data: page)
        confirmMusicControl(id, operation: op, controller: controller)
        clearPlaybackFailure(id, playing: actual.playing)
        persistSideTasks()
    }

    func confirmMusicControl(_ id: UUID, operation: String, controller: BrowserController?) {
        if operation == "play", controller?.failedPlayControl != nil { return }
        resolveTaskIssue(id, source: .playback, operation: operation)
        if let failure = controller?.failedPlayControl {
            musicErrors[id] = failure.detail
        } else {
            musicErrors[id] = nil
        }
    }

    func reportMusicControlError(_ id: UUID, operation: String, detail: String) {
        musicErrors[id] = detail
        let messageID = reportTaskIssue(id, source: .playback, detail: detail, operation: operation)
        guard operation == "play", let controller = musicBrowser(id), let page = controller.currentURL?.absoluteString,
            let messageID else { return }
        let media = controller.lastState["activeMediaSource"] as? String
        controller.failedPlayControl = (page, media?.isEmpty == false ? media : nil, detail, messageID)
    }

    func musicControl(_ id: UUID, operation: String, value: Double? = nil) {
        if operation == "pause" || (operation == "toggle" && sideTasks.first(where: { $0.id == id })?.playing == true) {
            musicJobs.removeValue(forKey: id)?.cancel()
            musicRevisions[id] = UUID()
            musicLoading.remove(id)
        } else if musicLoading.contains(id) {
            return
        }
        let requested = operation == "toggle"
            ? (sideTasks.first(where: { $0.id == id })?.playing == true ? "pause" : "play") : operation
        taskRanking.record(id, .control)
        musicJobs[id] = Task { [weak self] in
            guard let self else { return }
            do { try await performMusicControl(id, operation: requested, value: value) } catch is CancellationError {
            } catch {
                if sideTasks.contains(where: { $0.id == id }) {
                    reportMusicControlError(id, operation: requested, detail: error.localizedDescription)
                }
            }
            onResize?(windowSize)
        }
    }

    func startQueuedMusic(_ track: MusicTrack, id: UUID) {
        guard !musicLoading.contains(id) else { return }
        musicJobs[id] = Task { [weak self] in
            guard let self else { return }
            do { try await playMusicTrack(track, id: id) } catch is CancellationError {} catch {
                musicErrors[id] = error.localizedDescription
                reportTaskIssue(id, source: .playback, detail: error.localizedDescription, operation: "queue")
            }
            onResize?(windowSize)
        }
    }

    func playMusicTrack(_ track: MusicTrack, id: UUID, requestedAt: Date = Date()) async throws {
        try Task.checkCancellation()
        try await wakeDormantSource(id, replacingMedia: true)
        guard let controller = musicBrowser(id), !controller.disposed,
            let index = sideTasks.firstIndex(where: { $0.id == id })
        else { throw CancellationError() }
        try controller.authorizePlayback(requestedAt: requestedAt, origin: "music_selection")
        let ticket = UUID()
        musicRevisions[id] = ticket
        musicLoading.insert(id)
        musicErrors[id] = nil
        let queue = sideTasks[index].musicQueue ?? MusicQueue()
        sideTasks[index].listening = true
        sideTasks[index].prefersSource = false
        defer {
            if musicRevisions[id] == ticket { musicLoading.remove(id) }
            persistSideTasks()
            onResize?(windowSize)
        }
        if (activeRequest?.startPolicy ?? settings.taskStartPolicy) == .interfaceFirst { controller.waitForInterface() }
        await controller.applyPlaybackPolicy()
        func checkOwner() throws {
            try Task.checkCancellation()
            guard musicRevisions[id] == ticket, musicBrowser(id) === controller, !controller.disposed,
                !controller.userPausedPlayback, sideTasks.contains(where: { $0.id == id }) else { throw CancellationError() }
        }
        try await playbackSources.play(track, replacement: { original in
            try checkOwner()
            if let queue = sideTasks.first(where: { $0.id == id })?.musicQueue,
                let next = queue.matchingReplacement(for: original, available: { !playbackSources.avoids($0.url) }) {
                return next
            }
            let generation = controller.navigationGeneration
            let focus = controller.audioFocusHeld
            let replacement = try await YouTubeDiscovery.replacement(for: original, model: self)
            try checkOwner()
            guard generation == controller.navigationGeneration, focus == controller.audioFocusHeld else { throw CancellationError() }
            return replacement
        }, attempt: { candidate in
            try checkOwner()
            guard let i = sideTasks.firstIndex(where: { $0.id == id }) else { throw CancellationError() }
            let current = sideTasks[i].musicQueue?.current
            var updated = sideTasks[i].musicQueue ?? queue
            if let current, playbackSources.avoids(current.url) { updated.current = nil }
            updated.upcoming.removeAll { $0.id == track.id }
            updated.select(candidate)
            sideTasks[i].musicQueue = updated
            sideTasks[i].sourceURL = candidate.url
            try await startMusicSource(candidate, controller: controller, id: id, queue: updated, ticket: ticket)
        })
    }

    private func startMusicSource(_ track: MusicTrack, controller: BrowserController, id: UUID, queue: MusicQueue, ticket: UUID) async throws {
        let start = Date()
        var acquiredFocus = !controller.audioFocusHeld
        try Task.checkCancellation()
        _ = try await controller.action(["action": "navigate", "url": track.url])
        var baseline: Double?
        var startedPlayback = false
        var configured = false
        repeat {
            try Task.checkCancellation()
            guard musicRevisions[id] == ticket, !controller.disposed, !controller.userPausedPlayback,
                !(acquiredFocus && controller.audioFocusHeld),
                sideTasks.contains(where: { $0.id == id })
            else { throw CancellationError() }
            let page = try await controller.observe()
            let state = MusicPlayback(page)
            if state.videoID == track.id, !state.ad, page["playbackFailed"] as? Bool == true { throw PlaybackSourceUnavailable() }
            if state.videoID == track.id, state.ready, !state.ad {
                if !configured {
                    _ = try await controller.action(["action": "media", "operation": "volume", "value": queue.volume])
                    _ = try await controller.action(["action": "media", "operation": queue.muted ? "mute" : "unmute"])
                    if state.seekable {
                        _ = try await controller.action([
                            "action": "media", "operation": queue.repeatOne ? "loop" : "unloop",
                        ])
                    }
                    configured = true
                    if let plan = BuiltinCards.music(observation: page),
                        let i = sideTasks.firstIndex(where: { $0.id == id }),
                        sideTasks[i].customCompact != true
                    {
                        sideTasks[i].plan = plan
                        if browser.id == id {
                            surface = plan
                            hasCustomSurface = true
                        }
                    }
                    if controller.waitingForInterface {
                        controller.releaseInterface()
                        await controller.applyPlaybackPolicy()
                        acquiredFocus = !controller.audioFocusHeld
                    }
                }
                if !state.playing, !startedPlayback {
                    // A single attempt; never repeatedly restart a buffering player or an ad.
                    startedPlayback = true
                    do { _ = try await controller.action(["action": "media", "operation": "play"]) }
                    catch {
                        try Task.checkCancellation()
                        let latest = try await controller.observe()
                        if MusicTrack.videoID(latest["url"] as? String ?? "") == track.id, latest["playbackFailed"] as? Bool == true {
                            throw PlaybackSourceUnavailable()
                        }
                        throw error
                    }
                    if queue.muted { _ = try await controller.action(["action": "media", "operation": "mute"]) }
                }
                if state.playing, let first = baseline, state.position > first + 0.2,
                    page["audible"] as? Bool == true || queue.muted || queue.volume == 0
                {
                    receiveMusicState(id, data: page)
                    clearPlaybackFailure(id, playing: state.playing)
                    resolveTaskIssue(id, source: .playback, operation: "queue")
                    Diagnostics.record(
                        "music_playback_ready", ["taskID": id.uuidString, "seconds": Date().timeIntervalSince(start)])
                    return
                }
                if state.playing { baseline = baseline ?? state.position } else { baseline = nil }
            } else {
                baseline = nil
            }
            try await Task.sleep(for: .milliseconds(200))
        } while Date().timeIntervalSince(start) < 30
        throw AppError.message(
            "YouTube has not started this track. Open the source to check loading or sign-in, then try Play.")
    }
}
