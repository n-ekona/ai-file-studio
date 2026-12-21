// Icons for the application launcher. On Windows `app.getFileIcon` returns the
// plain shortcut glyph for every .lnk, so shortcuts are resolved first and the
// icon of their target program (or their explicit icon file) is used instead.
import path from "node:path";

export function createAppIconResolver({ app, shell, nativeImage }) {
  async function fileIcon(target) {
    try {
      const img = await app.getFileIcon(target, { size: "large" });
      return img && !img.isEmpty() ? img : null;
    } catch {
      return null;
    }
  }

  /** Native image for a program or shortcut, or null when none can be found. */
  return async function appIcon(target) {
    if (path.extname(target).toLowerCase() === ".lnk") {
      let link = null;
      try {
        link = shell.readShortcutLink(target);
      } catch {
        /* broken or non-local shortcut: fall back to the plain file icon */
      }
      if (link) {
        // IconLocation can carry an index as plain text ("file.exe,3").
        const ref = String(link.icon || "");
        if (ref) {
          const iconFile = ref.replace(/,\s*-?\d+\s*$/, "").replace(/^"|"$/g, "");
          const img = /\.ico$/i.test(iconFile)
            ? nativeImage.createFromPath(iconFile)
            : await fileIcon(iconFile);
          if (img && !img.isEmpty()) return img;
        }
        if (link.target) {
          const img = await fileIcon(link.target);
          if (img) return img;
        }
      }
    }
    return fileIcon(target);
  };
}
