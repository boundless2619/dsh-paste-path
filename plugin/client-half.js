/**
 * dsh-paste-path — CLIENT half (dynamic Cordis plugin)
 *
 * Usage: this file is a plain JavaScript FUNCTION BODY. In the DSH web GUI,
 * paste its entire content into the cordis_define tool's `code.client` field.
 * Then cordis_run the package and approve it in the Run card.
 *
 * What it does:
 *  - Listens for `paste` events on the window (capture phase, so it runs
 *    before the app's own handler).
 *  - When the clipboard contains FILES and the focus is in a text field
 *    (the chat composer), it takes over the paste and asks the host half
 *    (`host.call('paste-paths', …)`) for the real absolute paths.
 *  - Inserts the paths at the caret. Paths containing spaces are quoted.
 *  - If the host returns nothing (e.g. a screenshot paste — no file list on
 *    the clipboard), it re-dispatches the paste so the app's own
 *    image-attachment behavior still works.
 *
 * Browser requirement: Chromium-based (window/document listeners,
 * DataTransfer, ClipboardEvent). Edge/Chrome are fine.
 */
return {
  apply(ctx) {
    ctx.effect(() => {
      let reentering = false

      const isEditable = (t) => t != null && typeof t.matches === 'function' && t.matches('textarea, input')

      const insertText = (el, text) => {
        const proto = el.tagName === 'TEXTAREA'
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
        const value = typeof el.value === 'string' ? el.value : ''
        const start = el.selectionStart != null ? el.selectionStart : value.length
        const end = el.selectionEnd != null ? el.selectionEnd : start
        const before = value.slice(0, start)
        const after = value.slice(end)
        const sep = before.length > 0 && !/\s$/.test(before) ? ' ' : ''
        setter.call(el, before + sep + text + after)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        const caret = start + sep.length + text.length
        try { el.setSelectionRange(caret, caret) } catch (err) { /* ignore */ }
      }

      // Fallback: let the app's own onPaste run (e.g. pasted screenshots have
      // no FileDropList path, keep the existing image-attach behavior).
      const redispatch = (target, files) => {
        try {
          const dt = new DataTransfer()
          for (const f of files) dt.items.add(f)
          const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
          reentering = true
          try { target.dispatchEvent(ev) } finally { reentering = false }
          return true
        } catch (err) {
          return false
        }
      }

      const onPaste = async (e) => {
        if (reentering) return
        const data = e.clipboardData
        if (data == null || data.files == null || data.files.length === 0) return
        const target = e.target
        if (!isEditable(target)) return
        if (target.disabled || target.readOnly) return
        e.preventDefault()
        e.stopPropagation()
        const files = Array.from(data.files)
        const infos = files.map((f) => ({ name: String(f.name || ''), size: f.size || 0, type: String(f.type || '') }))
        let paths = []
        try {
          const res = await host.call('paste-paths', { files: infos })
          if (res != null && Array.isArray(res.paths)) paths = res.paths
        } catch (err) {
          console.error('[paste-path] resolve failed:', err)
        }
        if (paths.length > 0) {
          insertText(target, paths.map((p) => (p.includes(' ') ? '"' + p + '"' : p)).join(' '))
          return
        }
        if (!redispatch(target, files)) {
          insertText(target, files.map((f) => String(f.name || '')).join(' '))
        }
      }

      window.addEventListener('paste', onPaste, true)
      return () => window.removeEventListener('paste', onPaste, true)
    })
  }
}
