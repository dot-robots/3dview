# 3dview

The Dot Robots 3D view as one HTML element, for reveal.js slides and other web pages. A YAML file says what to
show, and words in the text can be linked to parts of the model.

```html
<script type="module" src="3dview.js"></script>

<a href="3d:gripper">The gripper</a> holds things.
<dot-3dview src="arm.yaml"></dot-3dview>
```

In Markdown slides a linked word is `[the gripper](3d:gripper)`. The [slides](https://github.com/dot-robots/slides) tool already loads
3dview; its **3D view** deck is a working example.

- Point at a word and its part lights up; point at a part and its word does
- Click either to keep it on, and click again to let go
- Drag the background to turn the model, drag a robot's part to move its joint, double-click to reset the view

## Build

```bash
npm install
npm run build
npm test
```

`dist-engine/engine.js` is only for apps (see [How it is built](#how-it-is-built)).

`dist/` then has `3dview.js`, `image.js`, the `linked-*.js` they share and `occt/` (the STEP reader, only fetched when needed). Keep them together, and
serve them over http.

## Files it opens

URDF, STEP, IGES, BREP, STL, OBJ (with its .mtl), GLB/glTF, DAE, PLY and 3MF. A `src` can also be the 3D file itself.

Paths are relative to the YAML file. Z is up; glTF files, and DAE files that say so, are Y-up and are turned.
For others, set `up: y`. Coordinates are in the file's own units: meters for URDF and glTF, millimeters for STEP.

## The YAML file

Everything is optional. Switches are `true` or `false`. Mistakes are shown on the view.

```yaml
model: arm.urdf
grid: true
axes: false              # axes at the origin
viewAxes: false          # the world's x, y and z in the bottom right corner, turning with the view (drag to move)
mouse: default           # mouse controls like freecad, onshape, fusion or solidworks
background: none         # any CSS background
fadeEdges: true          # the edges fade into the page
view: iso                # front, back, left, right, top, bottom
                         # {from: [x, y, z], to: [x, y, z]}: camera position, and what it looks at
                         # {from: top, fit: gripper, zoom: 1.5}: a side, a part to fill the view with
perspective: true        # false: no perspective, so with view: top it's a plan from straight above
joints: {elbow: 45}      # degrees, or meters for sliding joints; for every robot that has it
drag: true               # joints can be dragged
show: [joints, frames]   # for robots: joints, limits, frames, names, collision, connections (lines between frames)
inspect: false           # true: shows part names, coordinates and camera views to copy into this file

parts:
  gripper:                     # the name to use in links
    match: [hand, finger_*]    # names in the model; * is anything. Default: the name above
    color: red                 # red, green, blue, orange, amber, purple, teal and gray are the theme's; or any CSS color
    opacity: 1
    visible: true
    label: Gripper
    labelAt: [0.3, 0, 0.4]     # default: the middle of the part
    hover:                     # while pointed at. Any of color, opacity, visible and label, and:
      highlight: true
      fade: true               # everything else goes see-through
      view: {fit: gripper}     # from a word only, like joints
      joints: {finger: 0.03}
    click: {}                  # the same settings, for when it's clicked. Default: the same as hover
```

**Extra shapes** have the same settings as parts (except `match`), and are linked to in the same way:

```yaml
objects:
  tip:   {type: point, at: [0, 0, 1], size: 0.02}
  axis:  {type: line, from: [0, 0, 0], to: [0, 0, 1], width: 3, arrow: true, dashed: true}
  path:  {type: line, points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]]}
  floor: {type: plane, at: [0, 0, 0], normal: [0, 0, 1], size: [2, 1], opacity: 0.25}
```

- `on: hand` makes a shape move with that part (its coordinates are still the scene's)
- `onTop: true` shows it through the model

**Several models:**

```yaml
models:
  arm: arm.urdf
  table: {src: table.step, position: [0, 0, -0.5], rotation: [0, 0, 90], scale: 0.001, up: z}
```

**Color from the text:** give the word a color, and a part takes it:
`[the arm](3d:arm) <!-- .element: style="color: teal" -->`

**From JavaScript** (a deck's `deck.js`): `document.querySelector('dot-3dview').hover('gripper')`, and `hover(null)` to end it.

## Pictures

`<dot-image>`, in `image.js`, does the same for a picture (SVG, WebP, PNG, JPEG...). Its words are `[the camera](image:camera)`.

```html
<script type="module" src="image.js"></script>

The <a href="image:camera">camera</a> is on top.
<dot-image src="board.yaml" alt="The board"></dot-image>
```

Scroll to zoom in, drag to move around when zoomed in, and double-click to go back. A `src` can also be the picture itself.

```yaml
image: board.svg
background: white                     # any CSS background
view: {fit: camera}                   # a part to fill the view with, or {box: [x, y, width, height]}; zoom: 1.5 goes closer
inspect: true                         # shows names and coordinates; click to mark points to copy into this file

parts:
  camera:
    match: [camera_module, lens_*]    # SVG only: ids, or names from Inkscape. Default: the name above
    color: blue                       # of the highlight, the label and the word
    label: Camera
    labelAt: [120, 40]
    opacity: 1                        # opacity and visible are for parts of an SVG
    visible: true
    hover: {fade: true, view: {fit: camera}}   # as in 3D, without joints
    click: {}
  port: {box: [120, 40, 60, 30]}      # a place on any picture: x, y, width, height
  led: {circle: [300, 80, 12]}        # x, y, radius
  cable: {outline: [[0, 0], [90, 10], [60, 80]]}
```

Coordinates are pixels, or an SVG's viewBox units, from the top left.

## How it is built

- `src/viewer/`, `src/urdf/`: the 3D engine, from the live viewer and urdf-editor
- `src/engine.js`: that engine for apps with their own page, built to `dist-engine/engine.js`. The urdf-editor is made with it
- `src/viewer/collisions.js`: where a robot's parts overlap, with [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh)
  and [three-bvh-csg](https://github.com/gkjohnson/three-bvh-csg). Only apps use it so far
- `src/viewer/measure.js` and `features.js`: distances between faces, edges, corners and round holes.
  `world.js`: the world's axes and planes, to pick those too; `face-view.js`, `orbit.js`: looking square at a face
- `src/viewer/mesh-info.js`, `frames.js`: how heavy the mesh files are, and how quickly it all draws
- `src/viewer/masses.js`: what parts weigh, and whether that fits their size; `section.js`: cuts through the robot, filled with what `contour.js` finds
- `src/viewer/outside.js`: where the visual shapes stick out of the collision shapes; `gone-wires.js`: what a simpler version lost; `detail-advice.js`: how much detail this computer can draw while moving; `wires.js`: wires on the faces, or only corners
- `src/config.js`: reads and checks the YAML
- `src/scene.js`: models, parts, shapes, labels
- `src/index.js`: the `<dot-3dview>` element
- `src/image.js`, `src/picture.js`: `<dot-image>`
- `src/linked.js`: the linked words, for both

Only views on screen are running. STEP, IGES and BREP are read by [occt-import-js](https://github.com/kovacsv/occt-import-js)
(LGPL-2.1, unmodified, licenses in `dist/occt/`).
