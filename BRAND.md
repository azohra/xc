# xc by Azohra brand guide

xc by Azohra is an open-source cross-country software toolkit for free flight.
It helps pilots, clubs, and developers parse flight logs, audit airspace
compliance, score cross-country routes, export instrument tasks, and render 3D
flight replays.

## Name

- Write **xc** in lowercase in product prose and branded lockups.
- Use **xc by Azohra** when the product must stand alone, including its first
  mention, page metadata, and accessibility labels.
- Keep the `@azohra/xc.*` package namespace unchanged.
- The name has no full stop.
- Keep the masthead descriptor confined to the brand lockup and root README.
- Name packages and capabilities in plain text, such as **xc · Core**,
  **xc · Airspace**, and **xc · Replay**. Do not invent separate logos,
  brand slogans, or feature nicknames.

## Audience and responsibility

This repository speaks to pilots, clubs, and developers building free-flight
analysis, compliance, or replay software. The project site documents the
packages and runs browser demos; it is not an official aeronautical briefing
service or competition scoring authority.

Downstream applications handle club rules, local site notes, safety language,
and legal notices. xc supplies inspectable parsers, geometry, compliance
checks, and rendering libraries. It does not replace pre-flight aeronautical
charts, NOTAMs, or pilot-in-command judgment.

Assume technical curiosity, not prior knowledge of the repository. Explain
aviation and soaring terms on first use (such as IGC, AGL, MSL, OpenAir, DAH,
and FAI closure). Credit the specifications, libraries, and datasets a method
depends on.

## Flight and airspace language

Keep these distinctions visible:

- logged GPS altitude (`altitudes`, matching terrain DEM elevation in MSL) and
  barometric pressure altitude (`altitudesBaro`, preferred for variometer rate
  and audited alongside GPS during airspace checks);
- XContest route optimization (`solveXContest` and `solveXcRoutes`) and formal
  FAI or HPAC record ratification, which additionally requires instrument
  approval, G-record verification, declarations, and official review;
- 3D airspace visualization or automated compliance audit output and a VFR
  pilot's legal obligation to verify current aeronautical charts, the
  Designated Airspace Handbook (DAH), the Canada Flight Supplement (CFS), and
  active NOTAMs before flying; and
- ground-track drift or instrument-estimated wind and actual ambient weather.

Write in plain pilot and engineering English. State units, reference frames
(WGS84, MSL or AGL, metres or feet), and material limitations beside the values
they qualify. Preserve missing data (`null` pressure altitude, absent terrain
elevation, missing G-record) rather than fabricating a zero or placeholder.

## Visual system

Use plain, high-legibility surfaces where terrain, flight tracks, and airspace
volumes stay readable ahead of interface chrome. Keep headings in sentence case
and use straight quotes in repository prose.

Reserve site accent colours for interaction and brand identity. Keep aviation
airspace categories and flight telemetry ramps (climb/glide, variometer,
altitude, AGL, and ghost tracks) on their own semantic palettes so a map
overlay never blends into UI controls.

## Surface boundaries

| Surface | Source |
| --- | --- |
| Project site and documentation | `site/src/styles/` and site components |
| Track telemetry and performance ramps | `core/src/track-colors.ts` and `core/src/performance.ts` |
| Aviation airspace category colours | `airspace/src/prisms.ts` |
| 3D scene layers, lighting, and default basemaps | `replay/src/deck.ts` and `replay/src/scene.ts` |

Do not copy colour hex values or layout tokens into prose; refer to the source
files above.

## Accessibility

- Meet WCAG AA contrast on supported surfaces.
- Keep keyboard focus visible and convey state without relying on colour alone.
- Pair airspace categories, compliance outcomes, and telemetry scales with
  labels, symbols, or numeric values.
- Respect reduced-motion preferences (`prefers-reduced-motion`) in camera
  transitions and animations.
- Keep flight metrics, compliance findings, and missing-channel notices
  readable without requiring hover or playback.

Package manifests define package names, versions, and entry points.
