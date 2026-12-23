import CoreBluetooth
import SwiftUI

struct BluetoothReceipt {
    let reply: String
    let match: Int
    let team: Int
    var review: Bool { reply.first == "C" }

    @MainActor
    static func receive(_ frame: String, store: SpreadsheetStore, sheet: UUID) throws -> Self {
        let parts = frame.split(separator: "|", omittingEmptySubsequences: false)
        guard store.document.sheetID == sheet, parts.count == 2,
              parts[0].wholeMatch(of: /[0-9A-F]{16}/) != nil,
              parts[1].utf8.count <= 245, parts[1].hasPrefix("QRSCOUT3-"),
              case .qrScoutLegacy(let fields) = try ScanPayloadService.parse(String(parts[1])),
              let match = Int(fields[1]), match > 0, let team = Int(fields[2]), team > 0
        else { throw CocoaError(.fileReadCorruptFile) }

        let outcome = try store.ingestBluetooth(String(parts[1]))
        return Self(reply: outcome + parts[0], match: match, team: team)
    }
}

@MainActor
final class BluetoothIntake: NSObject, ObservableObject, @preconcurrency CBCentralManagerDelegate, @preconcurrency CBPeripheralDelegate {
    static let names = ["Red 1", "Red 2", "Red 3", "Blue 1", "Blue 2", "Blue 3"]
    private let mailbox = CBUUID(string: "83240000-9810-4b7a-b445-19aa011cb002")
    private let store: SpreadsheetStore
    private var central: CBCentralManager?
    private var sheet: UUID?
    private var timer: Timer?
    private var services: [CBUUID] = []
    private var peers: [Int: CBPeripheral] = [:]
    private var channels: [Int: CBCharacteristic] = [:]
    private var busy: [Int: Date] = [:]
    private var confirmed = Set<Int>()
    @Published private(set) var code = ""
    @Published private(set) var status = "Start to pair nearby iPads. No Wi-Fi needed."
    @Published private(set) var devices = [Int: String]()
    @Published private(set) var latest = [Int: String]()
    @Published private(set) var received = [Int: Set<Int>]()
    @Published var selectedMatch = 1

    init(store: SpreadsheetStore) { self.store = store }

    func start() {
        guard central == nil, store.prepareIntegration(), let id = store.document.sheetID else { return }
        sheet = id
        let key = "Bluetooth.room." + id.uuidString
        code = UserDefaults.standard.string(forKey: key) ?? String(Int.random(in: 1000000000...9999999999))
        UserDefaults.standard.set(code, forKey: key)
        services = (1...6).map { CBUUID(string: "8324\(code.prefix(3))\($0)-9810-4b7a-b445-19aa011cb001") }
        received.removeAll()
        latest.removeAll()
        selectedMatch = 1
        central = CBCentralManager(delegate: self, queue: .main)
        timer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.poll() }
        }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        if central?.state == .poweredOn { central?.stopScan() }
        for i in Array(peers.keys) { drop(i) }
        devices.removeAll()
        central?.delegate = nil
        central = nil
        sheet = nil
        code = ""
        status = "Bluetooth stopped. QR scanning still works."
    }

    private func drop(_ i: Int) {
        if let peer = peers.removeValue(forKey: i) {
            peer.delegate = nil
            if central?.state == .poweredOn { central?.cancelPeripheralConnection(peer) }
        }
        channels[i] = nil
        confirmed.remove(i)
        busy[i] = nil
        devices[i] = "Reconnecting"
    }

    private func slot(_ peer: CBPeripheral) -> Int? {
        peers.first { $0.value === peer }?.key
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central === self.central else { return }
        guard central.state == .poweredOn else {
            for i in Array(peers.keys) { drop(i) }
            status = "Bluetooth unavailable. Check permissions or use QR."
            return
        }
        status = "Enter the code and a different station on each iPad. Keep QRScout open."
        scan()
    }

    private func scan() {
        guard let central, central.state == .poweredOn else { return }
        central.stopScan()
        let missing = services.indices.filter { peers[$0] == nil }.map { services[$0] }
        if !missing.isEmpty { central.scanForPeripherals(withServices: missing) }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peer: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard central === self.central, slot(peer) == nil,
              let advertised = advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID],
              let i = services.firstIndex(where: { advertised.contains($0) }), peers[i] == nil else { return }
        peers[i] = peer
        peer.delegate = self
        busy[i] = Date()
        devices[i] = "Pairing"
        central.connect(peer)
        if peers.count == 6 { central.stopScan() }
    }

    func centralManager(_ central: CBCentralManager, didConnect peer: CBPeripheral) {
        if let i = slot(peer) { peer.discoverServices([services[i]]) }
    }
    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peer: CBPeripheral, error: Error?) {
        if let i = slot(peer) { drop(i) }
    }
    func centralManager(_ central: CBCentralManager, didFailToConnect peer: CBPeripheral, error: Error?) {
        if let i = slot(peer) { drop(i) }
    }
    func peripheral(_ peer: CBPeripheral, didDiscoverServices error: Error?) {
        guard let i = slot(peer) else { return }
        guard error == nil, let service = peer.services?.first(where: { $0.uuid == services[i] }) else { drop(i); return }
        peer.discoverCharacteristics([mailbox], for: service)
    }
    func peripheral(_ peer: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard let i = slot(peer) else { return }
        guard error == nil, let channel = service.characteristics?.first(where: { $0.uuid == mailbox }) else { drop(i); return }
        channels[i] = channel
        peer.writeValue(Data(("H" + code).utf8), for: channel, type: .withResponse)
    }
    func peripheral(_ peer: CBPeripheral, didWriteValueFor channel: CBCharacteristic, error: Error?) {
        guard let i = slot(peer), channel === channels[i] else { return }
        guard error == nil else { drop(i); devices[i] = "Check pairing / code"; return }
        confirmed.insert(i)
        devices[i] = "Connected"
        busy[i] = Date()
        peer.readValue(for: channel)
    }

    func peripheral(_ peer: CBPeripheral, didUpdateValueFor channel: CBCharacteristic, error: Error?) {
        guard let i = slot(peer), channel === channels[i], confirmed.contains(i), let sheet else { return }
        guard store.document.sheetID == sheet else { stop(); return }
        guard error == nil, let data = channel.value, let frame = String(data: data, encoding: .ascii) else { drop(i); return }
        busy[i] = nil
        guard frame != "-" else { return }
        do {
            let receipt = try BluetoothReceipt.receive(frame, store: store, sheet: sheet)
            let detail = receipt.review ? "Review QR" : "Saved"
            latest[i] = "M\(receipt.match) · \(receipt.team) · \(detail)"
            if !receipt.review { received[receipt.match, default: []].insert(i) }
            busy[i] = Date()
            peer.writeValue(Data(receipt.reply.utf8), for: channel, type: .withResponse)
        } catch {
            devices[i] = "Not saved · check sheet or scan QR"
        }
    }

    private func poll() {
        guard central != nil else { return }
        guard store.document.sheetID == sheet else { stop(); return }
        guard central?.state == .poweredOn else { return }
        for i in Array(peers.keys) {
            if let started = busy[i] {
                if Date().timeIntervalSince(started) > 30 { drop(i) }
            } else if let channel = channels[i] {
                busy[i] = Date()
                peers[i]?.readValue(for: channel)
            }
        }
        if peers.count < 6 { scan() }
    }
}
