import XCTest
@testable import FieldScout

@MainActor
final class BluetoothTests: XCTestCase {
    private func frame(_ team: Int, points: Int = 10) throws -> String {
        let fields: [Any] = ["test",12,team,0,0,points,5,3,1,1,450,3,1,300,3,3,1,0,1,5,2,5,4,1,5,1,0,1,"test"]
        let payload = try JSONSerialization.data(withJSONObject: fields).base64EncodedString()
            .replacingOccurrences(of: "=", with: "").replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
        return "0123456789ABCDEF|QRSCOUT3-" + payload
    }

    func testBluetoothAndScannerShareDeduplicationAndSheetGuard() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = SpreadsheetStore(storageDirectory: dir)
        let sheet = try XCTUnwrap(store.document.sheetID)
        func submit(_ raw: String) throws -> BluetoothReceipt {
            try BluetoothReceipt.receive(raw, store: store, sheet: sheet)
        }
        for team in 90101...90106 {
            let receipt = try submit(frame(team))
            XCTAssertEqual(receipt.team, team)
            XCTAssertEqual(receipt.match, 12)
            XCTAssertEqual(receipt.reply,"A0123456789ABCDEF")
        }
        XCTAssertEqual(try submit(frame(90101)).reply,"D0123456789ABCDEF")
        XCTAssertTrue(try submit(frame(90101,points:16)).review)
        let qr = String(try frame(90102).dropFirst(17))
        guard case .duplicate = try store.ingestScan(qr) else { return XCTFail("QR fallback duplicated") }
        try store.ingestScan(String(frame(90107).dropFirst(17)))
        XCTAssertEqual(try submit(frame(90107)).reply.first,"D")
        XCTAssertThrowsError(try submit("0123456789ABCDEF|QRSCOUT3-AA"))
        XCTAssertThrowsError(try BluetoothReceipt.receive(frame(90108),store:store,sheet:UUID()))
        XCTAssertEqual(SpreadsheetStore(storageDirectory: dir).meaningfulRowCount,7)
        if let external = ProcessInfo.processInfo.environment["QRSCOUT_BLE_FRAME"] {
            XCTAssertEqual(try submit(external).reply,"A" + external.prefix(16))
        }
    }

    func testFailedDiskSaveAndLostReceipt() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = SpreadsheetStore(storageDirectory: dir)
        let sheet = try XCTUnwrap(store.document.sheetID)
        let raw = try frame(90101)
        try FileManager.default.removeItem(at: dir)
        for _ in 0..<2 {
            XCTAssertThrowsError(try BluetoothReceipt.receive(raw,store:store,sheet:sheet))
        }
        try FileManager.default.createDirectory(at: dir,withIntermediateDirectories:true)
        XCTAssertEqual(try BluetoothReceipt.receive(raw,store:store,sheet:sheet).reply.first,"D")
        XCTAssertEqual(SpreadsheetStore(storageDirectory:dir).meaningfulRowCount,1)
    }
}
