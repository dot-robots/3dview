// The mouse controls to choose from: the viewer's own, and the defaults of well-known CAD programs.
//
// drag: the buttons held (added up: 1 left, 2 right, 4 middle) and keys -> what dragging does.
// Without drag, it's OrbitControls' own. wheelBack: scrolling back (towards you) zooms in.
export const NAVIGATION = {
  default: { name: 'Default', hint: [['Drag', 'to orbit'], ['Right-drag', 'pan'], ['Scroll', 'zoom']] },
  freecad: {
    name: 'FreeCAD', // its default style, CAD
    hint: [['Middle + left-drag', 'to orbit'], ['Middle-drag', 'pan'], ['Scroll', 'zoom']],
    drag: { 4: 'pan', 5: 'orbit', 6: 'orbit', '2+shift': 'orbit', '2+ctrl': 'pan', '2+ctrl+shift': 'zoom' },
  },
  onshape: {
    name: 'Onshape',
    hint: [['Right-drag', 'to orbit'], ['Middle-drag', 'pan'], ['Scroll', 'zoom']],
    drag: { 2: 'orbit', 4: 'pan', '2+ctrl': 'pan' },
  },
  fusion: {
    name: 'Fusion 360',
    hint: [['Shift + middle-drag', 'to orbit'], ['Middle-drag', 'pan'], ['Scroll back', 'zoom in']],
    drag: { 4: 'pan', '4+shift': 'orbit', '4+ctrl+shift': 'zoom' },
    wheelBack: true,
  },
  solidworks: {
    name: 'SolidWorks',
    hint: [['Middle-drag', 'to orbit'], ['Ctrl + middle-drag', 'pan'], ['Scroll back', 'zoom in']],
    drag: { 4: 'orbit', '4+ctrl': 'pan', '4+shift': 'zoom' },
    wheelBack: true,
  },
};

/** What dragging does with these buttons and keys (a pointer event's): 'orbit', 'pan', 'zoom' or undefined. */
export const dragAction = (nav, e) => nav.drag[`${e.buttons}${e.ctrlKey || e.metaKey ? '+ctrl' : ''}${e.shiftKey ? '+shift' : ''}`];
