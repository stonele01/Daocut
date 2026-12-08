<p align="center">
  <img src="docs/logo-light.svg#gh-light-mode-only" alt="Daocut" height="72">
  <img src="docs/logo-dark.svg#gh-dark-mode-only" alt="Daocut" height="72">
</p>

<p align="center"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

# Daocut

Daocut is a local AI video editing workspace for livestream product clips. It combines a timeline editor, agent chat, product analysis and reusable video plans. The Windows company edition adds employee accounts, feedback and optional company-hosted updates. Model keys and personal projects stay on each user's computer.

## Product workflow

1. Use **Transcribe and discover products** to prepare a livestream. Product names and ranges can be corrected; saved manual ranges determine subsequent analysis.
2. Select one occurrence and analyze its speech. Saved analysis is reused; returning lectures are separate selections.
3. Compose plans with a product introduction, selling point, current quoted price and purchase close. Price and benefits are separate. Each opening has at most three substantively different plans, fewer when material is insufficient.
4. Preview plans in the right panel. Preview leaves the timeline unchanged; **Edit this plan** opens an independent personal draft. Each draft keeps its own edits when switching or reopening.
5. Select plans and use the existing export dialog for separate Jianying drafts or one combined project. Personal drafts take priority; combined plans follow their displayed order.

The editor also supports footage, images, audio, HTML scenes, subtitles and its existing export formats. A project is a folder containing `film.html` and its assets; see the [manual](packages/daocut/MANUAL.md) and [film format](packages/daocut/SPEC.md).

Current release & live progress are tracked in [docs/HANDOFF-CURRENT.md](docs/HANDOFF-CURRENT.md) (latest LAN release: **0.2.107**). Historical **0.2.77** notes: selected-range export now decodes ahead of transport-stream cuts and verifies both audio and video coverage before assembling the Jianying draft. Combined Jianying exports leave one second between selected plans. Shared product discovery refreshes while waiting and supports reviewed recovery by the original account. Successful shared reanalysis becomes the default while old analysis and structures remain accessible in history; see the [0.2.75 handoff](docs/archive/handoff/legacy/HANDOFF-0.2.75.md). Original result associations and complete manual lecture ranges are retained from [0.2.74](docs/archive/handoff/legacy/HANDOFF-0.2.74.md). The export dialog also offers one combined project; see the [0.2.73 handoff](docs/archive/handoff/legacy/HANDOFF-0.2.73.md). Both modes save only the used media ranges. Four saved 30–40 second plans from a 30.25 GB recording produced about 200.5 MB of shared media in 46 seconds on the local acceptance machine. See the [selected export handoff](docs/archive/handoff/legacy/HANDOFF-0.2.72.md) for verification, editing limits and retry instructions, the [0.2.71 handoff](docs/archive/handoff/legacy/HANDOFF-0.2.71.md) for the preceding scope fix, and the [development guide](docs/DEVELOPMENT.md) for implementation paths. Jianying acceptance on another physical computer remains outstanding.

## Use or develop

Employees should use the installer supplied by their administrator. Deployment instructions are in the [company release guide](docs/DAOCUT-COMPANY-RELEASE.md) and [company service guide](apps/company-service/README.md).

For source development, use Node 24 (minimum 22.18), pnpm 9.15.9, Git, FFmpeg and ffprobe:

```sh
git clone https://github.com/stonele01/Daocut.git
cd Daocut
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
```

Before starting Studio or the desktop app, configure a separate project library, shared home, exports directory and port as described in [CONTRIBUTING.md](CONTRIBUTING.md). Development defaults can otherwise reuse an existing project library. Use mock responses and synthetic media for tests.
