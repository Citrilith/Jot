import XCTest

@MainActor
final class VoiceTests: XCTestCase {
  func testMissingInputStops() {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments = ["-StallInput", "-FailInput"]
    app.launch()
    XCTAssertTrue(app.staticTexts["Connected"].waitForExistence(timeout: 7))
    app.buttons["Voice mode"].tap()
    app.buttons["Soniox"].tap()
    XCTAssertTrue(app.staticTexts["Paired test voice"].waitForExistence(timeout: 7))
    app.buttons["Start voice"].tap()
    let start = app.alerts.buttons["Start voice"]
    XCTAssertTrue(start.waitForExistence(timeout: 4))
    start.tap()
    let reason =
      "The iPhone stopped sending microphone samples. Check your audio input and try again."
    XCTAssertTrue(app.staticTexts[reason].waitForExistence(timeout: 10))
    XCTAssertTrue(app.buttons["Start voice"].waitForExistence(timeout: 6))
    XCTAssertTrue(app.staticTexts[reason].exists)
  }

  func testStalledInputRecovers() {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments = ["-StallInput"]
    app.launch()
    XCTAssertTrue(app.staticTexts["Connected"].waitForExistence(timeout: 7))
    app.buttons["Voice mode"].tap()
    app.buttons["Soniox"].tap()
    XCTAssertTrue(app.staticTexts["Paired test voice"].waitForExistence(timeout: 7))
    app.buttons["Start voice"].tap()
    let start = app.alerts.buttons["Start voice"]
    XCTAssertTrue(start.waitForExistence(timeout: 4))
    start.tap()
    XCTAssertTrue(app.staticTexts["Cedar test"].waitForExistence(timeout: 8))
    app.buttons["End conversation"].tap()
    XCTAssertTrue(app.staticTexts["Conversation ended."].waitForExistence(timeout: 6))
  }

  func testDemoToSecureVoice() {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launch()
    func has(_ text: String) {
      XCTAssertTrue(app.staticTexts[text].waitForExistence(timeout: 8), "Expected \(text)")
    }
    func tap(_ text: String) {
      let control = app.buttons[text]
      XCTAssertTrue(control.waitForExistence(timeout: 6), "Missing \(text)")
      if !control.isHittable { app.swipeUp() }
      control.tap()
    }
    has("Connected")
    has("Sunday hike")
    tap("Trail map")
    has("Checked Trail map.")
    tap("Clear screen")
    has("New screen")
    XCTAssertFalse(app.buttons["Trail map"].exists)
    tap("Undo")
    has("Sunday hike")
    tap("Shopping list")
    has("Groceries")
    tap("Add counter")
    has("Guests")
    tap("Increase Guests")
    has("Guests is now 1.")
    tap("Undo")
    has("Undid the last change.")
    tap("Voice mode")
    tap("On this iPhone")
    has("Ready")
    has("Sunday hike")
    tap("Rain jacket")
    has("Checked Rain jacket.")
    tap("Clear screen")
    has("New screen")
    tap("Undo")
    has("Sunday hike")
    tap("Add counter")
    tap("Increase Guests")
    has("Guests is now 1.")
    tap("Voice mode")
    tap("Shared demo")
    has("Groceries")
    tap("Voice mode")
    tap("On this iPhone")
    has("Guests is now 1.")
    tap("Undo")
    has("Undid the last change.")
    tap("Voice mode")
    tap("Soniox")
    has("Paired test voice")
    tap("Start voice")
    has("Start voice with Soniox?")
    tap("Cancel")
    let field = app.textFields["Ask for a screen"]
    XCTAssertTrue(field.waitForExistence(timeout: 5))
    field.tap()
    field.typeText("Wait for me")
    tap("Send request")
    tap("End conversation")
    has("Conversation ended.")
    field.tap()
    field.typeText("Build the plan")
    tap("Send request")
    has("Dinner together")
    has("Pick a starter")
    tap("End conversation")
    has("Conversation ended.")
    tap("Start voice")
    let start = app.alerts.buttons["Start voice"]
    XCTAssertTrue(start.waitForExistence(timeout: 4))
    start.tap()
    has("Mac receiving audio")
    has("Cedar test")
    has("Cedar trail")
    has("Hikers")
    tap("End conversation")
    has("Conversation ended.")
    XCTAssertFalse(app.staticTexts["Cedar test"].exists)
    tap("Voice mode")
    tap("Shared demo")
    has("Groceries")
  }
}
