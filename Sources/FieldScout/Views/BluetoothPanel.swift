import SwiftUI

struct BluetoothPanel: View {
    @EnvironmentObject private var radio: BluetoothIntake

    var body: some View {
        GroupBox("QRScout · Direct Bluetooth") {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Button(radio.code.isEmpty ? "Start Bluetooth" : "Stop Bluetooth") {
                        if radio.code.isEmpty { radio.start() } else { radio.stop() }
                    }
                    if !radio.code.isEmpty { Text(radio.code).font(.title3.monospacedDigit().bold()) }
                    Text(radio.status).foregroundStyle(.secondary)
                }
                if !radio.code.isEmpty {
                    let seen = radio.received[radio.selectedMatch] ?? []
                    Stepper("Match \(radio.selectedMatch) · \(seen.count)/6 Bluetooth receipts this session",
                            value: $radio.selectedMatch, in: 1...9999)
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 3), alignment: .leading) {
                        ForEach(0..<6, id: \.self) { i in
                            VStack(alignment: .leading) {
                                Text("\(i+1) · \(BluetoothIntake.names[i]) · \(radio.devices[i] ?? "Waiting")").bold()
                                Text(seen.contains(i) ? "Received" : "Missing for selected match")
                                    .foregroundStyle(seen.contains(i) ? Color.green : Color.orange)
                                Text(radio.latest[i] ?? "No submissions yet").font(.caption)
                            }
                        }
                    }
                }
            }.padding(8).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
