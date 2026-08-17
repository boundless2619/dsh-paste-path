/**
 * dsh-paste-path — HOST half (dynamic Cordis plugin)
 *
 * Usage: this file is a plain JavaScript FUNCTION BODY. In the DSH web GUI,
 * paste its entire content into the cordis_define tool's `code.host` field
 * (the field expects a function body that returns a Cordis plugin, so the
 * `return { ... }` below is exactly right). Then cordis_run the package.
 *
 * What it does:
 *  - Registers a package-private RPC handler `paste-paths`.
 *  - When the browser half pastes a file, this handler reads the WINDOWS
 *    clipboard's file drop list (CF_HDROP) to recover the REAL absolute
 *    paths of the copied files. Browsers never expose real paths — only
 *    names — so the clipboard is the only reliable source.
 *
 * Cross-version note: the clipboard is read through a nested STA
 * PowerShell process using .NET (`[System.Windows.Forms.Clipboard]::
 * GetFileDropList()`), which works on BOTH Windows PowerShell 5.1 and
 * PowerShell 7+. The original `Get-Clipboard -Format FileDropList` form
 * exists only in 5.1 — on PowerShell 7 it fails silently and returns no
 * paths, which made pasted files fall back to DSH's own image handling.
 *
 * Sandbox note: the clipboard query runs with mode `danger-full-access`.
 * The dynamic host half hangs under the HOST root context (no session
 * object), so it cannot resolve a session-scoped policy; the ACL sandbox
 * runner cannot start for the agentless fallback workspace root (its temp
 * dir sits inside the fallback workspace). The command is fixed and
 * read-only (no filesystem access), so running it unconfined is safe.
 */
return {
  apply(ctx) {
    const resolvePolicy = () => {
      const sp = ctx.get('sandboxPolicy')
      if (sp === undefined) return undefined
      try {
        return sp.resolve({ mode: 'danger-full-access' })
      } catch (err) {
        return undefined
      }
    }

    const readClipboardPaths = async () => {
      const shell = ctx.get('shell')
      if (shell === undefined) return { paths: [], source: 'no-shell', error: null }
      try {
        const p = resolvePolicy()
        // Cross-version clipboard read: spawn a nested STA PowerShell and
        // read the file drop list through .NET (System.Windows.Forms).
        // Works on BOTH Windows PowerShell 5.1 and PowerShell 7+ — unlike
        // `Get-Clipboard -Format FileDropList`, which exists only in 5.1
        // and fails silently on PowerShell 7.
        const inner = [
          'Add-Type -AssemblyName System.Windows.Forms',
          '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
          '$OutputEncoding = [System.Text.Encoding]::UTF8',
          '$l = [System.Windows.Forms.Clipboard]::GetFileDropList()',
          'if ($null -eq $l -or $l.Count -eq 0) { exit 0 }',
          '$l | ForEach-Object { [string]$_ }'
        ].join('; ')
        const command = [
          // Force UTF-8 on stdout so non-ASCII (e.g. Chinese) paths survive
          // the pipe to Node. Works under FullLanguage (danger-full-access).
          '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
          '$OutputEncoding = [System.Text.Encoding]::UTF8',
          '$ErrorActionPreference = "SilentlyContinue"',
          '$inner = \'' + inner + '\'',
          '$pwshCmd = Get-Command pwsh -ErrorAction SilentlyContinue',
          '$hostExe = if ($pwshCmd) { $pwshCmd.Source } else { Join-Path $env:WINDIR "System32\\WindowsPowerShell\\v1.0\\powershell.exe" }',
          '$lines = & $hostExe -NoProfile -STA -Command $inner 2>$null',
          'if ($null -eq $lines) { exit 0 }',
          '$lines'
        ].join('; ')
        const request = { command, timeoutMs: 8000 }
        if (p !== undefined) request.sandboxPolicy = p
        const result = await shell.run(shell.resolve(request))
        const text = result && result.stdout && result.stdout.text ? result.stdout.text : ''
        // Strip a possible UTF-8 BOM; split on CR/LF only. Do NOT trim lines:
        // Windows file names may legally end with a space, and trim would
        // corrupt such paths.
        const cleaned = text.replace(/^\uFEFF/, '')
        const raw = cleaned.split(/\r?\n/).filter((s) => s.length > 0)
        return { paths: Array.from(new Set(raw)), source: 'shell', error: null }
      } catch (err) {
        return { paths: [], source: 'error', error: err instanceof Error ? err.message : String(err) }
      }
    }

    ctx.effect(() => harness.handle('paste-paths', async (args) => {
      const files = args && Array.isArray(args.files) ? args.files : []
      const names = new Set()
      for (const f of files) {
        const n = typeof f === 'object' && f !== null ? String(f.name || '') : ''
        if (n) names.add(n.toLowerCase())
      }
      const d = await readClipboardPaths()
      let paths = d.paths || []
      // Match the pasted file names (from the browser) against the clipboard
      // file list. The paste itself is the authoritative signal, so if nothing
      // matches (e.g. non-ASCII name mangling), keep the raw clipboard list.
      if (names.size > 0 && paths.length > 0) {
        const matched = paths.filter((p) => names.has(String(p).split(/[\\/]/).pop().toLowerCase()))
        if (matched.length > 0) paths = matched
      }
      // Normalize to lossless JSON for the wire: error must be null, never
      // undefined (harness.handle rejects non-JSON values).
      return { paths, source: d.source || 'unknown', error: d.error == null ? null : d.error }
    }))
  }
}
