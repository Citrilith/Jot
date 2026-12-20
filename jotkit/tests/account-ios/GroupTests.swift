import XCTest

@MainActor
final class GroupTests: XCTestCase {
    func testSaveAcrossFailuresAndAccounts() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        func check(_ text: String) {
            XCTAssertTrue(app.staticTexts[text].waitForExistence(timeout: 6), text)
        }
        func tap(_ label: String) {
            let control = app.buttons[label]
            XCTAssertTrue(control.waitForExistence(timeout: 4), label)
            XCTAssertTrue(control.isEnabled, label)
            control.tap()
        }
        check("Welcome, Sam")
        let note = app.textFields.firstMatch
        note.tap()
        note.typeText("Remember")
        tap("Settings")
        check("Settings for Sam")
        tap("Profile")
        check("Hello, Sam")
        check("Reads 1 · Lists 2 · Saves 0")
        let name = app.textFields.firstMatch
        name.tap()
        name.typeText("Ada")
        tap("Reject")
        tap("Save name")
        check("Name taken")
        check("Hello, Sam")
        XCTAssertEqual(name.value as? String, "Ada")
        tap("Hold")
        tap("Save name")
        XCTAssertTrue(app.buttons["Release"].waitForExistence(timeout: 4))
        XCTAssertFalse(app.buttons["Saving…"].isEnabled)
        name.tap()
        name.typeText(" New")
        let later = name.value as? String
        XCTAssertTrue(later?.contains("New") ?? false)
        tap("Release")
        check("Hello, Ada L.")
        check("Reads 1 · Lists 2 · Saves 2")
        XCTAssertEqual(name.value as? String, later)
        tap("Home")
        check("Welcome, Ada L.")
        XCTAssertEqual(note.value as? String, "Remember")
        tap("Settings")
        check("Settings for Ada L.")
        check("Reads 1 · Lists 2 · Saves 2")
        tap("Profile")
        check("Hello, Ada L.")
        XCTAssertEqual(name.value as? String, later)
        tap("Lose")
        tap("Save name")
        check("Reads 2 · Lists 2 · Saves 3")
        check("Hello, " + (later ?? "") + " L.")
        XCTAssertTrue(app.descendants(matching: .any)["jot.error"].waitForExistence(timeout: 5))
        tap("Hold")
        tap("Save name")
        XCTAssertTrue(app.buttons["Release"].waitForExistence(timeout: 4))
        tap("Switch")
        check("Hello, Bea")
        check("Reads 3 · Lists 4 · Saves 4")
        XCTAssertEqual(name.value as? String ?? "", "")
        tap("Release")
        XCTAssertTrue(app.buttons["Release"].waitForNonExistence(timeout: 4))
        check("Hello, Bea")
        XCTAssertFalse(app.descendants(matching: .any)["jot.error"].exists)
        tap("Settings")
        check("Settings for Bea")
        tap("Home")
        check("Welcome, Bea")
        check("Reads 3 · Lists 4 · Saves 4")
        XCTAssertEqual(name.value as? String ?? "", "")
    }
}
