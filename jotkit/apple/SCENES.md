# Native model scenes

A server view can attach a small interactive 3D model to a Jot container. The SwiftUI host projects its faces into a Canvas. Models are self-contained data. The host never loads assets, executes instructions or sends requests on behalf of a scene.

## Attach a model

Give a section a part, for example `> section [part="hero"]:`. Include normal Jot text that still makes sense when the scene is absent. Send the following fields alongside the usual [server-view envelope](SERVER-VIEWS.md). Only send these fields to clients that support scenes. Older clients reject unknown style properties.

```json
{
  "styles": { "hero": { "scene": "token" } },
  "scenes": {
    "token": {
      "label": "Play token. Score {value}",
      "width": 240,
      "height": 128,
      "action": "increment",
      "step": 100,
      "objects": [{
        "center": [120, 64],
        "angles": [25, 4, -9],
        "motion": [4, 12, 40],
        "impulse": [9, -25],
        "faces": [
          {
            "origin": [0, 0, -5],
            "marks": [{"oval": [-40, -40, 80, 80], "fill": "#92502B"}]
          },
          {
            "origin": [0, 0, 5],
            "marks": [
              {"oval": [-40, -40, 80, 80], "fill": ["#FFFA94", "#F98021"], "stroke": "#FFFADC", "size": 2},
              {"at": [0, 0], "text": "{value}", "size": 18, "fill": "#102933"}
            ]
          }
        ]
      }]
    }
  }
}
```

The model appears beneath the container's existing content. Use `section`, `article`, `aside`, `flex`, `bare` or `header` outside forms and inline text. The host accepts up to four named models per envelope and three mounted scenes per page. Names contain 1–64 UTF-8 bytes. A malformed model invalidates the entire update, including models that are currently unused.

## Geometry and materials

All geometry values are integers. Canvas dimensions range from 32 to 2,048 with an aspect ratio between 1:2 and 5:1. The origin is the top left, X points right, Y points down and Z points toward the viewer. Numbers in position and geometry arrays range from −2,048 to 2,048. The scene scales to fit its container.

Each scene holds 1–24 objects. Each object needs a `center` pair for its on-screen pivot and one or more `faces`. Optional `angles` give yaw, pitch and roll in degrees from −360 to 360. Each face has a local XYZ `origin` and an array of marks. The default face is `front`. Other `side` values are `back`, `left`, `right`, `top` and `bottom`. An optional `slope` on a front face tilts its Y axis toward Z by −90 to 90 degrees. Omitted origins and angles default to zero.

Objects, faces and marks draw in listed order. Faces use orthographic projection, back-face culling and soft directional lighting. Put distant surfaces earlier and design around the permitted viewing angles. There is no depth buffer. The supported format targets stylized models such as [the cabinet, coins and badge in CitrusCon](../../examples/citruscon/views/scenes.json).

| Mark | Coordinates | Options |
| --- | --- | --- |
| `rect` | `[x, y, width, height]` | Positive dimensions, optional corner `radius` up to 256 |
| `oval` | `[x, y, width, height]` | Positive bounding box |
| `polygon` | `[x1, y1, x2, y2, …]` | 3–64 vertices, automatically closed |
| `at` | `[x, y]` | Centered `text`, required font `size` from 5–96, single fill color |

Use `fill` with a #RRGGBB or #RRGGBBAA color. Shapes can use an array of up to six colors and a `gradient` of `vertical` (default), `diagonal`, `horizontal` or `radial`. A shape's optional `stroke` takes a single color and `size` sets the line width from 1–96. Text and accessibility labels must contain 1–180 UTF-8 bytes without control characters. Each model allows at most 96 faces, 420 marks and 2,048 coordinate pairs across all marks.

## Motion and accessibility

A scene requires an accessible `label`. The action defaults to `none`. Use `flip` with `reverseLabel` to turn a model around its Y axis, or `increment` to advance a local counter. Only the counter uses `step` from 1 to 1,000. It starts at zero and wraps at 100,000. The host substitutes `{value}` in text and labels. Keep other substitutions on the server. The host retains the counter and pause preference in memory per workspace, revision and model name, up to 32 identities.

Optional per-object `motion` is a triple of vertical travel, yaw travel and speed. Each entry ranges from −90 to 90. Speed 90 gives one cycle every two seconds. Optional `impulse` is a pair of upward travel and yaw travel, each from −360 to 360, applied on a counter tap. A mark can also `rise` by −128 to 128. All travel defaults to zero.

A horizontal drag tilts the scene. Animated scenes offer a pause control. Reduced Motion keeps the artwork still and switches sides immediately. VoiceOver can activate the model and read its current label. Frame updates stop while paused or inactive. Model interactions are local visual state. Use ordinary Jot actions for persistent changes.
