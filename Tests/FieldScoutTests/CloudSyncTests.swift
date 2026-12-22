import XCTest
@testable import FieldScout

@MainActor
final class CloudSyncTests: XCTestCase {
    func testPublishedSummaryMatchesDesktopContract() throws {
        var doc = SheetDocument.starter()
        doc.ingestedScanPayloads = ["private"]
        doc.teamAnnotations = [TeamAnnotation(teamNumber: 8324, flag: .favorite, note: "private")]
        for (index, value) in [0:"private", 1:"3", 2:"8324", 5:"10", 9:"C", 10:"20", 15:"L2",
                               16:"yes", 24:"4", 28:"private"] {
            doc.rows[0].values[doc.columns[index].id] = value
        }
        let teams = AnalyticsEngine.analyze(document: doc).map(PublishedTeam.init)
        let data = try JSONEncoder().encode(teams)
        let result = try JSONSerialization.jsonObject(with: data) as? [[String:Double]]
        XCTAssertEqual(result, [["teamNumber":8324, "matches":1, "projectedEPA":65, "averageOffense":65,
                                 "averageAuto":25, "averageTeleop":20, "averageEndgame":20,
                                 "averageDefense":4, "breakdownRate":1]])
    }

    func testPendingRestartAndSheetReplacement() async throws {
        var saved: Data?
        var online = true
        var puts = 0
        let credential = "fs_publish_" + String(repeating: "a", count: 64)
        func makeClient() -> CloudSync {
            CloudSync(load: { saved }, save: { saved = $0 }, transport: { request in
                guard online else { throw URLError(.notConnectedToInternet) }
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer " + credential)
                let url = try XCTUnwrap(request.url)
                let json: String
                switch url.path {
                case "/v1/events": json = #"{"owner":8324,"events":[]}"#
                case "/v1/events/demo/keys": json = #"{"keys":[]}"#
                case "/v1/events/demo/snapshot":
                    XCTAssertEqual(request.httpMethod, "PUT")
                    puts += 1
                    json = #"{"revision":1}"#
                default: throw URLError(.badURL)
                }
                return (Data(json.utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
            })
        }
        var doc = SheetDocument.starter()
        doc.sheetID = UUID()
        let first = makeClient()
        first.start(doc)
        await first.connect(origin: "https://test.example", event: "demo", secret: credential)
        XCTAssertTrue(first.bound)
        XCTAssertEqual(first.connection?.auto, false)
        await first.connect(origin: "https://different.example", event: "demo", secret: "")
        XCTAssertFalse(first.message.isEmpty)
        XCTAssertEqual(first.connection?.origin, "https://test.example")
        await first.connect(origin: "https://test.example", event: "demo", secret: "")
        XCTAssertTrue(first.message.isEmpty)
        online = false
        await first.automatic(true)
        await first.sync()
        XCTAssertTrue(first.pending)
        first.saved(.starter())
        online = true
        let second = makeClient()
        second.start(doc)
        XCTAssertTrue(second.pending)
        XCTAssertEqual(second.connection?.auto, true)
        await second.sync()
        XCTAssertFalse(second.pending)
        let third = makeClient()
        third.start(doc)
        XCTAssertFalse(third.pending)
        doc.updatedAt.addTimeInterval(1)
        third.saved(doc)
        XCTAssertTrue(third.pending)
        third.saved(.starter())
        XCTAssertFalse(third.bound)
        await third.sync()
        XCTAssertEqual(puts, 1)
        await third.disconnect()
        XCTAssertNil(saved)
    }
}
