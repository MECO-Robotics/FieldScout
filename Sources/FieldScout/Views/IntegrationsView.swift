import SwiftUI

struct IntegrationsView: View {
    @ObservedObject var cloud: CloudSync
    let prepare: () -> Bool
    @State private var origin = ""
    @State private var event = ""
    @State private var secret = ""
    @State private var name = ""
    @State private var generated = ""
    @State private var confirmation: String?
    @State private var confirmed: (() -> Void)?

    private func confirm(_ prompt: String, action: @escaping () -> Void) {
        confirmation = prompt
        confirmed = action
    }

    var body: some View {
        Form {
            Section("Integrations") {
                Text("Publish team averages, projected EPA, match counts and breakdown rates. Scans and notes stay local.")
                TextField("Trusted server", text: $origin, prompt: Text("https://your-worker.workers.dev"))
                TextField("Event code", text: $event)
                SecureField("Publisher credential", text: $secret)
                if cloud.connection?.origin == origin && secret.isEmpty {
                    Text("Using the saved credential for this server. Change the event code and connect again to switch events.")
                        .font(.caption)
                }
                Button("Connect current sheet in manual mode") {
                    guard prepare() else { return }
                    let credential = secret.trimmingCharacters(in: .whitespacesAndNewlines)
                    secret = ""
                    generated = ""
                    Task {
                        await cloud.connect(origin: origin.trimmingCharacters(in: CharacterSet(charactersIn: "/ ")),
                                            event: event.lowercased().trimmingCharacters(in: .whitespaces),
                                            secret: credential)
                    }
                }
                .disabled(secret.isEmpty && cloud.connection?.origin != origin)
                if cloud.busy { ProgressView().controlSize(.small) }
                if cloud.blocked {
                    Text("Event changed elsewhere. Reconnect to confirm replacement.").foregroundStyle(.orange)
                } else if !cloud.message.isEmpty { Text(cloud.message).foregroundStyle(.red) }
            }
            if let connection = cloud.connection {
                Section("Team \(String(connection.owner)) · \(connection.event)") {
                    Text(connection.origin).textSelection(.enabled)
                    Text("Last sync: " + (connection.last?.formatted() ?? "Never"))
                    if cloud.bound {
                        Text(cloud.pending ? "Changes pending" : "Up to date")
                        Toggle("Automatic sync", isOn: Binding(get: { connection.auto }, set: { enabled in
                            if enabled {
                                confirm("Automatically replace summaries for \(connection.event) with this sheet?") {
                                    Task { await cloud.automatic(true) }
                                }
                            } else { Task { await cloud.automatic(false) } }
                        }))
                        Button("Sync now") {
                            confirm("Replace summaries for \(connection.event) with this sheet?") {
                                Task { await cloud.sync() }
                            }
                        }
                    } else {
                        Text("Sheet changed. Reconnect to confirm the event before publishing.").foregroundStyle(.orange)
                    }
                    Button("Disconnect") {
                        generated = ""
                        Task { await cloud.disconnect() }
                    }
                }
                Section("Read-only keys for \(connection.event)") {
                    HStack {
                        TextField("Integration name", text: $name)
                        Button("Generate key") {
                            Task {
                                generated = await cloud.changeKey(name: name)
                                if !generated.isEmpty { name = "" }
                            }
                        }.disabled(name.isEmpty || name.count > 64)
                        Button("Refresh") { Task { await cloud.refresh() } }
                    }
                    if !generated.isEmpty {
                        Text("Copy this key now. It cannot be shown again.")
                        HStack {
                            Text(generated).font(.caption.monospaced()).textSelection(.enabled)
                            Button("Copy") {
                                NSPasteboard.general.clearContents()
                                NSPasteboard.general.setString(generated, forType: .string)
                            }
                            Button("Hide") { generated = "" }
                        }
                    }
                    ForEach(cloud.keys) { key in
                        HStack {
                            VStack(alignment: .leading) {
                                Text(key.name)
                                Text("Created \(key.createdAt)\nLast used \(key.lastUsedAt ?? "Never")").font(.caption)
                            }
                            Spacer()
                            Button("Regenerate") { change(key, revoke: false) }
                            Button("Revoke", role: .destructive) { change(key, revoke: true) }
                        }
                    }
                }
            }
        }
        .disabled(cloud.busy)
        .formStyle(.grouped)
        .frame(width: 630, height: 650)
        .onAppear {
            origin = cloud.connection?.origin ?? ""
            event = cloud.connection?.event ?? ""
            if cloud.connection != nil { Task { await cloud.refresh() } }
        }
        .onDisappear { secret = ""; generated = "" }
        .alert(confirmation ?? "", isPresented: Binding(
            get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }
        )) {
            Button("Cancel", role: .cancel) {}
            Button("Continue", role: .destructive) { confirmed?() }
        }
    }

    private func change(_ key: CloudKey, revoke: Bool) {
        confirm((revoke ? "Revoke " : "Regenerate ") + key.name + "? The old key will stop working.") {
            Task { generated = await cloud.changeKey(id: key.id, revoke: revoke) }
        }
    }
}

struct IntegrationStatus: View {
    @ObservedObject var cloud: CloudSync

    var body: some View {
        SettingsLink {
            VStack(alignment: .leading, spacing: 4) {
                Label("Integrations", systemImage: "gearshape")
                if let connection = cloud.connection {
                    Text(connection.event + " · " + status)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(.plain)
        .padding()
    }

    private var status: String {
        if !cloud.bound { return "Sync paused" }
        if cloud.busy { return "Connecting…" }
        if !cloud.message.isEmpty || cloud.blocked { return "Check settings" }
        return cloud.pending ? "Changes pending" : "Up to date"
    }
}
