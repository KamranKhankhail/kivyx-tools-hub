// Adobe Swatch Exchange v1.0: big-endian framing and UTF-16BE names.
const GROUP_START = 0xc001;
const GROUP_END = 0xc002;
const COLOR = 0x0001;

function namedBody(name, extraBytes = 0) {
  if (typeof name !== "string" || name.includes("\0") || name.length >= 0xffff) {
    throw new Error("Invalid ASE name");
  }
  // Count UTF-16 code units, including the terminating NUL.
  const body = new Uint8Array(2 + 2 * (name.length + 1) + extraBytes);
  const view = new DataView(body.buffer);
  view.setUint16(0, name.length + 1);
  for (let i = 0; i < name.length; i++) {
    view.setUint16(2 + i * 2, name.charCodeAt(i));
  }
  return { body, view, nameEnd: 2 + 2 * (name.length + 1) };
}

export function writeAse({ paletteName, colorPalette }) {
  const blocks = [
    { type: GROUP_START, body: namedBody(paletteName).body },
    ...colorPalette.map((hex) => {
      if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error("Invalid RGB swatch");
      const { body, view, nameEnd } = namedBody(hex, 18);
      view.setUint32(nameEnd, 0x52474220); // ASCII "RGB "
      for (let channel = 0; channel < 3; channel++) {
        const start = 1 + 2 * channel;
        view.setFloat32(nameEnd + 4 + 4 * channel, parseInt(hex.slice(start, start + 2), 16) / 255);
      }
      view.setUint16(nameEnd + 16, 2); // Process color (not spot or global).
      return { type: COLOR, body };
    }),
    { type: GROUP_END, body: new Uint8Array(0) },
  ];

  const file = new Uint8Array(12 + blocks.reduce((size, { body }) => size + 6 + body.length, 0));
  const view = new DataView(file.buffer);
  view.setUint32(0, 0x41534546); // "ASEF"
  view.setUint16(4, 1);
  view.setUint16(6, 0);
  view.setUint32(8, blocks.length);
  let offset = 12;
  for (const { type, body } of blocks) {
    view.setUint16(offset, type);
    view.setUint32(offset + 2, body.length);
    file.set(body, offset + 6);
    offset += 6 + body.length;
  }
  return file;
}
