<h1 align="center">Sajda</h1>

<p align="center">
  <strong>Prayer times at the edge of your screen.</strong><br>
  A Windows app for local prayer times, a live timer, and illustrated reminders.
</p>

<p align="center">
  <a href="https://github.com/razak-tech/Sajda/releases/download/v1.0.0/Sajda_1.0.0_x64-setup.exe">
    <img src=".github/readme/install.png" width="300" alt="Download Sajda 1.0.0 for Windows x64">
  </a>
</p>

<p align="center">
  <a href="#preview">Preview</a> ·
  <a href="#install-on-windows">Getting started</a> ·
  <a href="#features">Features</a> ·
  <a href="#build-from-source">Build from source</a> ·
  <a href="#support-sajda">Support Sajda</a>
</p>

<p align="center">
  <a href="https://github.com/razak-tech/Sajda/releases/tag/v1.0.0">Version 1.0.0</a> · Windows x64 · English and Arabic
</p>

## Preview

<table>
  <tr>
    <td align="center" width="50%" valign="top">
      <img src=".github/readme/sajda-hover.gif" width="420" alt="The prayer panel slides into view when the pointer reaches the right edge"><br>
      <strong>Hover to see prayer times</strong>
    </td>
    <td align="center" width="50%" valign="top">
      <img src=".github/readme/sajda-themes.gif" width="420" alt="Switching between appearance themes in Sajda settings"><br>
      <strong>Switch themes</strong>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src=".github/readme/sajda-edge-placement.gif" width="840" alt="Sajda moves between the right, left, and top edges as the edge setting changes"><br>
      <strong>Move the panel to another edge</strong>
    </td>
  </tr>
</table>

## Install on Windows

1. Download and run the [Windows x64 installer](https://github.com/razak-tech/Sajda/releases/download/v1.0.0/Sajda_1.0.0_x64-setup.exe).
2. Open Sajda, choose your language, and search for your city. You can also ask Sajda to suggest an approximate city.
3. Choose whether to start Sajda with Windows and finish setup.
4. Hover over the screen edge to open the panel. Use the gear icon to change its settings, or open Sajda from the Windows notification area.

See [GitHub Releases](https://github.com/razak-tech/Sajda/releases) for available versions.

## Features

- **Local prayer times.** See Fajr, Dhuhr, Asr, Maghrib, and Isha for your chosen city. The highlighted card shows a countdown to the next prayer or the time since the previous one.
- **Prayer reminders.** Get an illustrated alert at prayer time. Preview your preferred sound in **Settings → Personal → Sounds**, or select **Silent**.
- **Display and placement.** Choose a connected monitor and use its top, left, or right edge. Adjust the panel height, corner radius, hover area, and opening delay.
- **Appearance and language.** Choose a color theme or switch between English and an Arabic interface that reads right to left.
- **Background and offline use.** Open Sajda from the Windows notification area and optionally start it when you sign in. Downloaded prayer times remain available offline while the saved schedule covers the current date.

## Privacy

Sajda stores preferences and cached prayer times on your device. City search sends your query to Open-Meteo. Sajda uses AlAdhan to retrieve prayer schedules for your selected location. If you request an approximate city suggestion, Sajda uses ipapi.co to look up your public IP address.

## Build from source

With Node.js, Rust, and the Tauri prerequisites for Windows installed, run these commands from the repository root:

~~~powershell
npm ci
.\node_modules\.bin\tauri.cmd build --bundles nsis --ci
~~~

The installer is written to **src-tauri/target/release/bundle/nsis/**.

[User guide and component map](UI-AND-USER-FLOW.md) · [Windows build verification](VERIFICATION.md)

## Support Sajda

If Sajda is useful to you, you can support its development with a coffee. Thank you for helping the project grow!

<p align="center">
  <a href="https://www.buymeacoffee.com/razak.dj" aria-label="Buy me a coffee">
    <img src=".github/readme/buy-me-a-coffee.png" alt="Buy Me a Coffee" width="220">
  </a>
</p>
