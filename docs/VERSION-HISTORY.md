# CAFM platform version history

Per-version change log of the web-portal PLATFORM_VERSION constant (apps/web-portal/lib/platform-version.ts). Add each new version entry here when bumping the constant; the .ts file stays a small facade.
V102 (Section 152) Educational mode, phase 1 (web only): a Learn toggle in the top
bar switches on per-view hint banners ("what you are seeing", dismissable per view),
a floating Ask / Suggest panel that stores a question or idea with the view link
and an optional client-compressed screenshot (max 800px JPEG, capped 120 KB, lists
capped at 20 entries, screenshots older than 14 days stripped on append), and an
admin page /admin/edu-feedback (site admins / superadmins) to read, answer and
triage both lists. Storage: two new state kinds eduQuestions / eduIdeas, saved
through the generic cafm_blocks_store path (no SQL; the splatShowcases precedent),
accepted by the strict stateSchema as loose records; the mobile schema is
passthrough and unaffected. Files: lib/education.ts, components/common/Education.tsx,
app/admin/edu-feedback/page.tsx, MainLayout wiring, cafm-data types, route schema +2
lines (route.ts now exactly at its 665-line cap). MASTER_SPEC Section 152.

V101 (Section 151) Per-room BIM membership in the Room Registry (web only): the
new "Check rooms against model" button fetches each bundled .ifc.gz, unpacks it
with the browser DecompressionStream and collects the quoted strings of every
IFCSPACE line (no web-ifc WASM); rooms of model-covered buildings then show an
honest "in model" / "not in model" chip instead of the per-building BIM chip,
the wizard inventory states membership, and the header shows which buildings
were scanned. MASTER_SPEC Section 151. Mobile unchanged (stays V38).

V100 (Section 150) Room Registry integrity view + decommission wizard (web only):
new /admin/room-registry page lists every room with geometry / CAD / BIM coverage
chips plus content counts, integrity tabs (No plan geometry, No BIM model, No CAD
plan, Dangling equipment), and a decommission wizard that inventories equipment,
desks, open + completed work requests, room PM schedules and freezes, then applies
every decision in ONE setData (rooms removed, equipment/desks moved or deleted,
open WRs moved or cancelled with reason, schedules retargeted or deactivated).
BIM-sourced equipment is never deleted; completed WRs and freezes are never
changed. MASTER_SPEC Section 150. Mobile unchanged (stays V38).

V99 (Section 149) targetKey writer fix: lib/equipment-migration.ts rewrite() no
longer does blind substring substitution inside PM targetKey values; segments are
split on "|" and only exact EQ:/BL:/FL:/RM: map matches are replaced, so a short
legacy equipment code can no longer recurse inside generated 10-digit codes
(root cause of the 97 MB / 562k-char digit-run incident). wr-target-repair.ts
still heals legacy-shape keys on save. MASTER_SPEC Section 149. Mobile unchanged.

V97 (Section 147) Normalize the last JSON blob kinds into typed tables: 15 remaining
cafm_blocks_store kinds (5 record arrays, 3 scalar lists, 7 singleton objects) move
to dedicated tables with typed columns + indexes; cafm_blocks view grows to 51 parts;
cafm_save_state diff-saves 50 kinds; API payloads byte-identical; the 4 scalar counters
stay as store rows. SQL-only: scripts/supabase-v97-normalize-store-kinds.sql, rehearsed
offline on local PostgreSQL 18.7 (17/17 checks), pasted by Gregor AFTER this deploy.
MASTER_SPEC Section 147. Mobile unchanged (stays V38).

V96 (Section 146) Queue classification before server contact + sync backoff: the mobile
sync classifies queued items from local IndexedDB only and persists FAILED marks before
the first server request (new lib/sync-queue-classify.ts), the X-CAFM-Revision fast path
is sent whenever nothing drainable remains, and background polling drops to 60 s after
a failed sync so a stuck tab stops hammering a struggling backend with full-state reads.
MASTER_SPEC Section 146. Mobile build V38.

V94 (Section 144) Lightweight sync: a client that offers its current revision
via the X-CAFM-Revision header now gets a tiny "unchanged" envelope without
the server reading the multi-megabyte state blocks at all; a full read is
fetched as one small request per site instead of a single cross-site
payload, and the mobile app polls every 15 s instead of 5 s.
MASTER_SPEC Section 144.
V95 (Section 145) Mobile queue drain + visible sync errors: no silent skips in
portal-sync (wrong-site/malformed items are marked FAILED with a readable reason
and kept, never deleted), request() gets 60s GET / 120s POST timeouts, the Sync &
Offline screen lists every non-SYNCED item, and FAILED items no longer block the
X-CAFM-Revision fast path. Mobile build V37.
V60 = Data integrity health check (Section 110): the rename cascade now also
rewrites the PM targetKey snapshot on work requests (and the location-keyed
audit family: campaigns, findings, inspections, CIFM people, onboarding),
a server-side heal keeps stale browser copies consistent, and the
supabase-v60-integrity-report.sql migration repairs the six drifted PM
snapshots plus the frozen legacy audit rows, backs every repaired row up,
and installs the 42-check cafm_integrity_report function backed by
cafm_v60_repair_backup. Plain Postgres + PostgREST only.
MASTER_SPEC Section 110.
V60.1 = addendum to Section 110 (no new section number): report-only fix in
supabase-v60-1-integrity-report-cifm.sql - cafm_integrity_report's
cifm_stationed_building_missing now joins buildings on the person's home
stationed_site_id instead of the partition site. No data changed; the warn
family stays 26 on 02-ESOC until the other four sites are seeded.
V61 = Section 111: locationRenameLog blob kind moved to the typed record table
public.location_rename_log (supabase-v61-location-rename-log-table.sql);
cafm_blocks view widened to 35 parts, cafm_save_state diff-saves 34 kinds.
App untouched; API payloads byte-identical.
V62 = Section 112: dedicated change_log record table (old_key/new_key/old_value/
new_value/modified_by/modified_date/modified_time/site_id) + generic logger in
the save pipeline + SuperAdmin-editable rule list (changeLogSettings) + /change-log page.
V63 = Section 113: the dashboard Recent Activity panel became a full history
browser: keyword search across WR id, user, kind and text; the first 20
matching entries render and further batches render only while you scroll
(never the whole history at once); the list keeps its own fixed-height
scroll area so the dashboard layout stays stable. Client-side only, the
kind `workRequests` Activity streams stay the payload source.
MASTER_SPEC Section 113.
V64 = Section 114: global search in the TopBar (components/modules/
GlobalSearch.tsx, wired into MainLayout): one box searches the live client
state across work requests, buildings, floors, rooms, equipment, PM
schedules, freeze periods, craftspeople and CIFM people at once; results
show grouped with per-category caps, counters and "+N more" module links;
"/" focuses the box; ArrowUp/ArrowDown/Enter keyboard navigation; each hit
deep-links to the owning module page. V1 navigates to the module; focus
hand-off to the exact item inside each module is a future candidate.
MASTER_SPEC Section 114.
V65 = Section 115: global search focus hand-off + equipment split-pane
scroll. Work request search hits now deep-link to the queue that owns
the WR (/preventive-maintenance, /fast-jobs, /long-jobs) and the ?wr=
effect opens the WR details popup right away, also when the hit is
clicked while already on that page (the query is stripped after
applying, so re-clicking the same hit reopens it). Equipment hits go
to /equipment?eq=<code>, which preselects the item and opens its
details panel. The equipment registry list and details panel now each
get their own viewport-height scrollbar on lg screens, so selecting a
row deep down the table never requires scrolling the page to find the
details; below lg the details panel scrolls into view on selection.
MASTER_SPEC Section 115.
V66 = Section 116: per-person permission exceptions. The new brainstorm
tab in People & Permissions ("6. Person Permission Exceptions") layers
exceptions on top of the role defaults: emerald = granted beyond the
roles, rose = denied despite the roles, slate = exactly the role
defaults. Covers module access (sidebar entry hidden + page blocked,
e.g. Fast Jobs), feature permissions (useApp.canAccess) and the
operational capability flags (resolveEffectivePermissions). Grants are
protect-railed: QA/audit and strictly role-determined capabilities can
be denied but never granted, hard-locked features are never granted, and
Super Admins are never restricted. New optional profile field
permissionExceptions, accepted by the save route (no DB migration;
userAccessProfiles stays a blob kind). Role editing is untouched.
MASTER_SPEC Section 116.
V67 = Section 117: person permission exceptions normalized for SQL and for
the audit trail (the first recorded graduation item of Section 116).
scripts/supabase-v67-person-permission-exceptions.sql adds the
public.person_permission_exceptions VIEW: one row per person and permission
key (person, role, permission_key, mode added/removed, updated_by,
updated_at, all sites at once) as a pure projection of the
user_access_profiles guaranteed source - deliberately no synced child table
and no triggers, because cafm_save_state deletes and reinserts every
profile row of a site on each save; a projection cannot drift. The app
never reads the view (SQL-editor query surface); rollback = drop view.
The history rides the existing change log: CHANGE_LOG_TYPES gained
person.permissionException, the save-pipeline diff now compares prev vs
next userAccessProfiles per person (recordKey = personName with id
fallback), so every exception set/change/reset lands in change_log with
who/when/old->new and shows on /change-log; recordKey person, cap 500
unchanged. change_log.change_type is free text, so no SQL table change is
needed for the history part; the view paste is the single SQL step.
ChangeLogSettingsCard now merges the full type catalogue into the shown /
toggled rules, so sites with pre-V67 saved settings still see and switch
the new rule (missing rules stay enabled by default).
MASTER_SPEC Section 117.
V68 = Section 118: remote ESA ground stations catalogue + Gaussian-splats
showcase library (management-demo preparation; requested after V66/V67).
New page /ground-stations (Workspace section, module key groundStations,
revocable through the V66 person exceptions like every other module):
tab 1 is the typed read-only station catalogue lib/remote-stations.ts -
the seven ESA-owned ESTRACK stations (Kourou, Santa Maria, Kiruna, Redu/
ESEC, Cebreros, Malargue, New Norcia; ESA public material, Nov 2026) with
coordinates (OpenStreetMap link), timezone, antennas (id/dish/bands/
purpose), the max-5-rooms technical building, helipad where known and the
STANDARD STATION KIT checklist (antenna+RF+timing, UPS + diesel generator
+ distribution, ops computers + ESOC links, KaBa access, fire + intruder
alarm, CCTV, HVAC, fence, lightning protection) - the same kit at every
station because they are unstaffed day to day and visited by selected
technicians (clearance management is planned on top of the V66 person
exceptions). Tab 2 is the splat library: a NEW persisted collection
splatShowcases (SplatShowcaseSchema in shared-schema; blob kind stored via
the generic cafm_blocks_store fallback, no SQL migration) whose entries
frame superspl.at (PlayCanvas SuperSplat public gallery) scenes as
iframes - paste the Embed-dialog iframe code or a scene URL; only
superspl.at hosts may be framed; categories showcase / training /
stationCapture, optional binding to a station or a free-text room target
(ESOC power plant, EAC ISS rooms), per-site partitioned, SiteAdmin+
managed. The in-app splat viewer itself is deliberately OUT of scope until
the viewer test in the other project concludes; embedded examples serve
the management demo and future technician training.
MASTER_SPEC Section 118.
V69 = Section 119: splat library editing + annotated share links + a real
manage permission. Investigation (2026-11-24, wire-verified): superspl.at
share links (https://superspl.at/s?id=<splat-hash>) are complete standalone
viewer pages with NO frame restrictions; the sse-bootstrap JSON carries
the owner's settings including the numbered annotation points with their
own click-to-zoom cameras, so embedding the SHARE link (not the plain
Embed-dialog iframe, whose splat may have no annotations) is the right
training artefact. SplatLibrary: paste accepts share links, scene links
and iframe code (unchanged superspl.at-only host rule); iframes now send
allow="fullscreen; xr-spatial-tracking"; every card gained Open-full-page,
Edit (pencil, prefilled form, saves editedBy/editedAt on the entry while
addedBy/addedAt stay the creation record) and the unchanged delete; the
explainer box tells the training story; training cards show the click-
the-numbered-points hint. New permission groundStations.manage (shared-
schema Permission enum + SiteAdministrator default; FEATURE_GROUPS row):
editing the library is no longer hardwired to SuperAdmin/SiteAdmin roles
but follows canAccess, so it is configurable per role in the Feature
Matrix and per person (+ / -) in the V66 exceptions tab, which both pick
the new row up automatically. Seeing the module was already revocable per
person (module.groundStations, V68).
MASTER_SPEC Section 119.
V70 = Section 120: Local Equipment Code + full equipment filtering. The
LocalEquipmentCode field (already in the shared schema, never the primary
key: EquipmentCode stays the immutable internal ID) becomes a first-class
operational identifier: flat-table column, quick-search and global-search
field, editable in the details panel and settable at creation, with the
[Location]_[Installation]_[Subcomponent] structure as guidance (soft
amber warning, never a hard block, so legacy values keep parsing and
renaming stays free). New filter engine (lib/equipment-filters.ts +
components/modules/equipment/EquipmentFilterPanel.tsx) shared by all
three registry views (equipment tree, location tree, flat table):
per-field "contains" rows (AND with search and status) and an advanced
AND/OR condition builder evaluated top to bottom, with a live match
count; tree views therefore filter by any field exactly like the flat
table. AddEquipmentModal extracted to components/modules/equipment/.
No schema, DB, SQL or mobile change.
MASTER_SPEC Section 120.
V71 = Section 121: discreet filter UI + demo Local Equipment Code
seeding. The V70 filter panel was a full-width band that pushed the
registry content down; the filter rows now live in a compact dropdown
popover anchored to the Filters button (a details element, the same
pattern as the status dropdown), the long explanation sentences became
hover tooltips, the match counter only renders while a filter is active,
and the hook no longer returns a separate panel element. Addendum
scripts/supabase-v70-1-local-equipment-codes.sql (belongs to Section 120,
no new section number): generates [Location]_[Installation]_
[Subcomponent] demo codes for every equipment row from a recognisable-
abbreviation dictionary (DOOR, LADD, WIND, ALAR, FEXT, UV, CHIL, AHU,
GEN, P, FT, ...), writes them to the data jsonb plus the
local_equipment_code mirror and bumps the per-site revision. Data-only;
no schema and no mobile change.
MASTER_SPEC Section 121.
V72 = Section 122: filter popover layout fix + loud active-filter
indicator (two follow-ups from V71 live use). (1) In the popover the
field select took its full natural width so the "contains" label, the
value input and the remove button collapsed away; every select now has
a fixed width (shrink-0), the value inputs keep a minimum width and the
popover widened to 34rem, so a filter row is always fully visible.
(2) Active filters are now impossible to miss: while any filter is on,
the Filters button turns solid blue and reads "⚑ Filters (n)", and an
amber strip appears under the toolbar in every registry view with the
active filter count, the live "showing X of Y equipment" count and a
Clear all filters button (the search box included), so nobody forgets
that a filter is hiding equipment.
MASTER_SPEC Section 122.
V73 = Section 123: domain-correct equipment kits + registry layout
follow-ups (three fixes from V72 live use). (1) Equipment kits: the demo
seed no longer generates the generic "<System> Installation /
SubEquipment / Component" trio (which produced rows like "Diesel
Generator SubEquipment" and codes like GEN1_GEN1); every installation
now carries a small, domain-correct kit, e.g. the diesel generator gets
Gas pump (Gas meter, Gas filter), Cooling (Thermometer), Oil pump (Oil
filter), with local codes S01-BL-111_GEN1_PUMP_MET and so on; section20
seed + Addendum scripts/supabase-v70-2-equipment-tree-restructure.sql
(belongs to Section 120, no new section number) restructures the live
database the same way: installations renamed ("Installation" suffix
dropped, codes [building]_[TYPE][seq]), old child rows renamed and
re-pointed keeping their EquipmentCode and history, missing kit rows
inserted, hand-built trees of more than 3 rows left untouched, nothing
deleted. (2) Registry layout: tree/location/flat headers are sticky while
scrolling, the left list scrolls horizontally, and a drag handle between
list and details lets you squeeze the details panel to any width
(15-85%, persisted per browser).
MASTER_SPEC Section 123.
V74 = Section 124: deeper equipment kits + flat table always fits the
panel (two follow-ups from V73 live use). (1) The kits got much more
realistic: every one of the 16 systems now carries 4 to 8 subequipment
rows with their own components, e.g. the diesel generator gained Fuel
tank (Level gauge), Starter battery (Battery monitor), Control panel
(Relay) and Exhaust muffler on top of Gas pump/Cooling/Oil pump; the
chiller gained Oil separator and Control panel (Controller); the AHU
gained Return fan (Fan motor), Humidifier (Steam valve), Damper set
(Actuator) and Heat recovery wheel; lift, boiler, UPS and the rest
equally. Addendum scripts/supabase-v70-3-equipment-kit-expansion.sql
(belongs to Section 120, no new section number) inserts ONLY the new
rows into the live database: each slot resolves to its expected local
code and is skipped when the row already exists, existing rows are
never renamed or deleted, and installations that V70.2 did not
normalise are skipped. (2) The flat table (all registries, shared
OverviewTable) now always fills the available width instead of using
fixed pixel column widths that overflowed the panel: column sizes stay
stored in pixels but render as relative shares, so the headers, the
per-column filter row and every column are fully visible at any panel
width without scrolling right; resizing a column just shifts the
shares.
MASTER_SPEC Section 124.
V75 = Section 125: sequential equipment codes + flat table sorting and
filter placement (follow-ups from V74 live use). (1) The V70.2/V70.3 kit
inserts took "max numeric code + 1" codes, which a pre-existing huge
real-asset code hijacked into values like 9047930756; the seed now gives
every site one contiguous small block (48 trio rows followed by the
extra kit rows, site 01 uses 0000000001..0000000145) and the addendum
scripts/supabase-v70-4-equipment-code-renumber.sql renumbers the
already-inserted live rows to continue each site's own small sequence
(0000000049, 0000000050, ...) in creation order, with children, work
request and schedule references following automatically. (2) The flat
equipment table now defaults to Local Equipment Code order (column
renamed from "Local Code"), so every installation sits together with
its subequipment and components; header-click sorting still overrides
it. (3) The ⚙ Filters dropdown moved to sit right after the view switcher
(Equipment Tree / Location Tree / Flat Table), before the search box, in
every view, so it stays at a fixed easy-to-find spot instead of drifting
to the far end of the toolbar.
MASTER_SPEC Section 125.

V76 (Section 126) equipment associations: a shared asset can now be
linked to several installations without touching the strict
parent-child hierarchy. The links live in a new side collection
(kind serves/feeds/cools/backsup plus an optional note) that persists
like the other blob collections. Managed from a card on the Hierarchy
tab of the equipment details; shown as badges in the FJ/PM/LJ work
request popups and as a new "Serves" column in the flat table. Demo
resets seed four example links per site. Rollback: revert the V76
commit and run scripts/supabase-v76-1-associations-rollback.sql.
MASTER_SPEC Section 126.

V77 (Section 127) shared rows in the Equipment Tree: an asset that
serves several installations now appears again under every installation
it serves, not only as a side-link card. The duplicate rows are clearly
marked: a chain badge with the link kind (serves / feeds / cools /
backs up), an amber tone and a tooltip explaining the duplication.
They stay leaves, obey the search filters, and clicking one opens the
real entry. The home row carries a chain badge with the number of
installations the asset serves, so the duplication is visible from both
sides. The flat table and the location tree never duplicate rows: one
row per asset, always.
MASTER_SPEC Section 127.

V78 (Section 128) association polish and graph explorer: removing a
shared link now always asks for confirmation (the button was already
limited to users with the Manage Equipment permission, and the action
re-checks it). Every association chip and badge is clickable and opens
the linked equipment's details, both in the details panel (in place)
and in the work request popups (deep link to the Equipment page with
the item preselected). New "Explorer" view in the Equipment Registry:
an MS Teams-style centered graph of one equipment's neighbourhood,
parent chain above, children below with connector lines, shared links
as amber chips; clicking any node re-centers the explorer so you can
walk the whole structure step by step.
MASTER_SPEC Section 128.

V79 (Section 129) export views to Excel: one plain "⬇ Excel" button per
list exports exactly what the user currently sees. Equipment Registry:
a toolbar button exports the filtered equipment set (all registry
columns incl. Serves, flat-table order). Work requests (PM, FJ, LJ
queues): a button next to the Columns menu exports the visible
columns and the filtered, sorted rows. Locations: each buildings /
floors / rooms table gets the same button, respecting hidden columns,
the filter row and the sort. Files are plain single-sheet .xlsx built
with the already-present xlsx library: header row plus one text row
per record, no styling.
MASTER_SPEC Section 129.

V80 (Section 130) Excel export polish: every exported file now has a
bold header row and a frozen top row, so the column labels stay visible
while scrolling. The xlsx library's community edition cannot write
styles or freeze panes (both Pro-only), so the export helper now builds
the .xlsx itself with a tiny dependency-free generator (verified with
openpyxl: values, bold and freeze all read back correctly). The same
three surfaces as V79 benefit automatically: Equipment, the PM/FJ/LJ
queues and the Locations tables.
MASTER_SPEC Section 130.

V81 (Section 131) People & Permissions restructure: the page now has
four tabs without the old numbering: People Directory (the onboarding
queue moved in at the top, with the pending badge, instead of being a
separate tab), Roles & Permissions (five flat sub-views: FM People &
Access, Trades: Main & Deputy, Feature Permissions, Operational
Capabilities, Exceptions; replacing the old three tabs with their
nested toggles and retiring the "(Brainstorm)" label), LJ Stage Matrix
and Teams & Notices. The legacy login-accounts block stays as the
collapsed details block inside FM People & Access. Old ?tab= links keep
redirecting to the closest new tab.
MASTER_SPEC Section 131.

V82 (Section 132) Trades assignments table like Equipment: the
Long Job Main / Deputy Managers by Trade list in People & Permissions
(Roles & Permissions, Trades: Main & Deputy) now uses the shared
OverviewTable, so it gains the per-column header filter row, the
column show/hide/reorder/resize menu, column-header sorting and the
built-in Excel export, plus a new ⚙ Filters dropdown (field filters +
advanced AND/OR conditions, the Equipment Registry experience) and a
details panel that opens on the right side on row click: the list and
the details each scroll on their own with the column headers staying
visible, so even a selection at row 100 keeps the details visible.
Edit, the notification toggle and delete (now with a confirmation)
moved into the details panel; the Add Assignment form is unchanged.
MASTER_SPEC Section 132.


V86 (Section 136) cad-plans bucket fix: the first real plan upload failed
with HTTP 404 because the bucket was created via the PostgREST path
/rest/v1/storage.buckets, which the Supabase project does not expose.
Bucket creation now uses the documented Storage API /storage/v1/bucket,
checks existence first, tolerates an already-existing bucket, and reports
a clear hint when the configured key is not allowed to create buckets.
MASTER_SPEC Section 136.

V87 (Section 137) CAD room cleanup: a "Remove CAD rooms" card on the
Locations floor details panel deletes every CAD-imported room on that one
floor in a single action (rooms whose polygon came from a DXF upload; BIM
and manually created rooms are kept, and CAD rooms that still hold
equipment, desks, work requests or PM schedules stay with a confirmation
note). The lib/locations.ts helpers isCadImportedRoom and
cadRoomRemovalPlan mirror the per-room delete guards.
MASTER_SPEC Section 137.

V88 (Section 138) floor plan visibility everywhere: the Floor Plans page
gains Building and Floor dropdowns in its header (switching updates the
app-wide location context and clears any deep link), and the Locations
details panels show a compact plan preview of the selected floor (room
outlines with codes, the uploaded CAD drawing underneath, click a room
to jump to it; the room panel highlights the selected room). New
component locations/FloorPlanPreview.tsx reuses CadPlanLayer.
MASTER_SPEC Section 138.

V93 (Section 143) Safe reload instead of dangerous reset: the Reset Demo
Data button is gone from the header (its store function is now gated behind
a password prompt) and a "Reload from server" button takes its place,
discarding the browser's pending drafts and re-hydrating from the saved
server state. Born from the real incident where a stale tab resurrected a
server cleanup and a bloated browser copy could not sync (32 MB limit).
MASTER_SPEC Section 143.

V92 (Section 142) Labels fit their rooms: floor plan room labels are
sized to stay inside the room's own outline, and a label that cannot fit
at a readable size appears only while the room is hovered (every room
also carries a native tooltip with its code and name). Shared fitting
helper in lib/cad-geometry.ts; applied to Floor Plans and the Locations
floor plan preview. Roadmap note: the planned dual geometry source moves
to the next version, the admin Room Registry view after that.
MASTER_SPEC Section 142.

V91 (Section 141) Collision-safe CAD import: room codes must be unique
across the whole site (database primary key is site + room code), so an
imported code already used by a room in another building (or another
floor of the same building) is prefixed with the building id tail
("02-Z" -> "Z-101") before the merge and every rename is reported in
the import message. Companion state cleanup: the wrong basement plan
was removed from 02-S_V1 and its CAD geometry stripped from those rooms.
MASTER_SPEC Section 141.

V90 (Section 140) One upload, both jobs: uploading a DXF through
"Upload DXF" now also stores the drawing as the floor plan (rooms and
underlay from a single file), the plan layer no longer flickers when
the sync engine replaces the world object, and the Plan panel gains a
"Remove plan" button (record deleted + audit entry; the stored file
stays in the bucket; rooms untouched).
MASTER_SPEC Section 140.

V89 (Section 139) Floor Plans never strands the user: the empty
"Please select a floor" screen now carries the same Building selector,
so picking a building jumps straight to its first floor without a detour
through Locations. Companion to the V88 header dropdowns.
MASTER_SPEC Section 139.
V85 (Section 135) AutoCAD Architecture room outlines: the DXF parser now
handles rings that touch themselves (door notches traced out-and-back,
shafts traced inline; the inner loop becomes a hole with its area
subtracted), auto-corrects a lying unit header (metres claimed while
every coordinate is a millimetre) from the drawing size, never treats
area texts like 24.52m2 as room codes, and lets a shaft outline whose
label is stacked metres away claim its code by matching the code's drawn
area label. Shared ring geometry moved to lib/cad-geometry.ts.
MASTER_SPEC Section 135.

V84 (Section 134) Real CAD layer support: rooms are now also derived
from wall lines (Revit/AutoCAD exports with no room polylines), labels
on any layer are read (codes may start with a dash), Python "No room
boundaries" falls back to the improved TS engine, extraction reports
notes, and the plan overlay gains an Auto-fit button.
MASTER_SPEC Section 134.

V83 (Section 133) CAD plans: upload DXF/PDF/PNG/JPG drawings per floor,
draw them under the room overlays, align tool, Supabase Storage bucket.
V103 (Section 153) ESA-preparation WP-1: deny-by-default API authorization
(new lib/server-auth.ts: CAFM_SYNC_TOKEN >= 32 chars required in production,
CAFM_ALLOW_OPEN_SYNC and CAFM_ALLOW_DEMO_RESET explicit transition switches,
timing-safe compare), token checks on the CAD/BIM routes, browser token
plumbing (new lib/api-auth.ts), CORS restricted to own host + localhost +
CAFM_ALLOWED_ORIGINS, the geslo123 reset password removed with the demo reset
feature-gated (new lib/feature-flags.ts), Firebase client SDK and root
Firebase config removed, the superspl.at splat showcase gated by
NEXT_PUBLIC_CAFM_ENABLE_SPLAT, example.com QR placeholders internalized,
QRCodeUrl schema relaxed from URL to plain string.
MASTER_SPEC Section 153.

V104 (Section 154) ESA-preparation WP-2, phase 1: server-authoritative
actor context behind a pluggable auth adapter (new lib/server/actor.ts:
ActorContext + AuthAdapter + DevTokenAuthAdapter; the future OIDC adapter
for ESA implements the same interface, no ESA claims invented now). Write
actors are resolved against the site's own user registry server-side;
unverified actors are logged (observe mode) until CAFM_STRICT_ACTOR=1
turns on 403 rejection; modified_by is stamped from the verified actor
instead of the self-asserted X-CAFM-Person header; read-side claims are
observe-logged while GET stays token-gated so token-only scripts keep
working. The Monday sync-parse fix moves to V105.
MASTER_SPEC Section 154.

V105 (Section 155) ESA-preparation WP-3, phase 1: the state persistence
mechanics (backend resolution, Supabase PostgREST transport, atomic file
replacement, error mapping) move from the cafm-state route into the new
server-only lib/server/database.ts, establishing the database seam: a
DatabaseAdapter interface that a future PgAdapter (direct node-postgres
against a local Docker Postgres 16) implements without touching the route
or any business code. Behavior identical to the inline code it replaces
(same requests, same error strings, same file semantics); route.ts shrinks
657 -> 558 lines. The Monday sync-parse fix moves to V106.
MASTER_SPEC Section 155.

V106 (Section 156) ESA-preparation WP-3, phase 2a: the object-storage seam.
New server-only lib/server/object-storage.ts: ObjectStorage interface
(ensure/put/get/delete/publicUrl) with SupabaseStorageAdapter (the current
public-read cad-plans bucket, behavior identical to the inline route code)
and LocalFileStorageAdapter (private-by-default files under .data/files,
no public URL; reads will stream through the authorized /api/files route in
phase 2b). The cad-plans route uploads through the adapter now; its
responses, checks and error texts are unchanged. Phase 2b switches the
clients to /api/files, retires public URLs and wires BIM storage through the
same seam. The Monday sync-parse fix moves to V107.
MASTER_SPEC Section 156.

V108 (Section 157) ESA-preparation WP-3, phase 2b: plan files stream through
the authorized /api/files/[...path] route (token-gated GET via the
ObjectStorage seam, both backends; deployed as part of this change set, the
route is inert until clients use it). New client helper lib/plan-file.ts
fetches the bytes with the Authorization header and hands out cached
object URLs (plans are immutable, storage paths end in a UUID), because
<img>/SVG/anchors cannot send headers. CadPlanLayer and CadPlanManager
render, align and open drawings through the helper; CadUpload and the
cad-plans route stop requiring/returning the public bucket URL, and the
state schema makes publicUrl optional: the public-bucket finding from the
readiness report is closed. Records saved before this change keep their
publicUrl as a legacy fallback. BIM storage (.data/bim) is already
private-by-default and token-gated; its remaining durability gap (ephemeral
disk) is fixed by the WP-4 Docker volume, so its seam wiring (needs list/
metadata operations on the ObjectStorage interface) is deliberately NOT
bundled with this change set. The Monday sync-parse fix remains V107.
MASTER_SPEC Section 157.

V109 (Section 158) ESA-preparation WP-4, containers: the LOCAL-POC profile
from the readiness report becomes runnable code. New production Dockerfile
(multi-stage node:20-bookworm-slim, corepack pnpm@9.15.9 per packageManager;
build stage runs the same build-cloud gate as Render with the browser
tokens baked in as build args, runtime stage starts with the render.yaml
command as USER node), .dockerignore, docker-compose.yml (db: postgres:16
with pgdata volume and a two-script init - postgres-poc-roles.sql for
PostgREST's anon role plus the plain-PG-compatible supabase-v44-blocks.sql,
the legacy table-era scripts are NOT mounted; postgrest v12.2; app with the
appdata volume at .data and a fetch healthcheck; nginx on port 80 only so a
clean machine starts without certificates), nginx/cafm.conf (200m body,
300s timeouts, security headers, commented ESA TLS block), .env.example and
docs/DOCKER-START.md (clean-machine start + verification). App-side:
resolveObjectStorage() honors CAFM_OBJECT_STORAGE=local (mixed profile -
SUPABASE_URL is a bare PostgREST for the DATA path while plan files live on
the app volume, streamed by /api/files), and the cad-plans route drops the
Supabase-only env pre-check and local-backend refusal: both backends work
end to end. The database seam is untouched; a direct node-postgres
PgAdapter and the data migration rehearsal are WP-5. The Monday sync-parse
fix remains V107.
MASTER_SPEC Section 158.

V110 (Section 159) ESA-preparation WP-5, migration rehearsal: the live data
moves into the WP-4 LOCAL-POC stack. New scripts/migrate-rehearsal.cjs
exports every site's envelope from the live state API (read-only, the same
path as backup-state.cjs) and imports it through the same cafm_save_state
rpc the app uses, preserving the source revision - a raw data move with no
app-route merge or audit re-stamping. New scripts/reconcile-report.cjs
reads both stacks and compares revision parity, per-collection counts for
every top-level state key, and a canonical whole-state digest; its
destination read goes through the local app API, so migrated data must
pass the app's full state schema. New docs/REHEARSAL.md is the runbook.
Compose fixes found while planning this: PGRST_DB_ANON_ROLE removed
(PostgREST must run as the owner "cafm" - the anon role holds no table
grants and would have broken the app's reads while the SECURITY DEFINER
rpc kept writing), and a loopback-only 127.0.0.1:3100 host port added for
the rehearsal scripts. No app code changes beyond this version constant;
the live deployment is never written by the rehearsal. The Monday
sync-parse fix remains V107.
MASTER_SPEC Section 159.

V111 (Section 160) ESA-preparation WP-5 fix, plain-HTTP backend opt-out:
the first end-to-end rehearsal run surfaced the last integration gap of
the LOCAL-POC profile: resolveBackend() rejected SUPABASE_URL=http://nginx:3100
with "Supabase URL must use HTTPS" (the V105 guard is https-or-localhost,
and a Docker service name is neither). CAFM_ALLOW_HTTP_BACKEND=1 now
explicitly trusts a plain-HTTP backend URL for exactly this case - the
internal compose network that never leaves the machine; the Docker POC
compose sets it, Render does not, so live behavior is identical. No other
app code changes; the rehearsal scripts and the imported data are
untouched. The Monday sync-parse fix remains V107.
MASTER_SPEC Section 160.

V112 (Section 161) ESA-preparation WP-6, ops readiness: the deployment
becomes observable. New public /api/health (no token by design): 200/503
with status, platform version, uptime, a tiny database probe through the
database seam and the startup env validation - never any secrets. New
lib/server/logging.ts (leveled JSON lines, CAFM_LOG_LEVEL, correlation
ids) wired into the cafm-state route and the actor observe logs, message
texts unchanged; new middleware.ts stamps X-Request-Id onto every /api/*
request and echoes it back. New instrumentation.ts + env-check.ts run
the environment validation once per server start (instrumentationHook
enabled in next.config.js) and log the server's version banner. New
lib/server/equipment-check.ts: observe-mode strict EquipmentSchema
validation on every state save (the mobile app's own shared schema) -
drift is logged, never rejected; enforcement is a one-line flip once
the counts stay zero (the IsInstallation drift class can never wedge
the mobile queue silently again). backup-state.cjs accepts
CAFM_STATE_API so the same green-backup ritual covers the local POC
stack; docs/DOCKER-START.md gains the health verification step and the
local backup recipe. The Monday sync-parse fix remains V107.
MASTER_SPEC Section 161.

V113 (Section 162) save-rpc gateway retry: Supabase's shared PostgREST gateway
occasionally answered 504 on the big-site cafm_save_state call (observed live
on 02-ESOC: two mobile saves delayed minutes and surfaced the red sync banner
before the V95/V96 mobile retry stack recovered them), so the route now sends
the save rpc through supabaseRequestWithRetry: one retry after 2 s on gateway
blips (502/503/504) only. Double-apply safe: the rpc is atomic,
revision-checked and mutation-id deduped, so a retry whose first attempt
actually committed returns the revision conflict (409) and the client's
reload path resolves cleanly. All other errors, messages and status codes
are unchanged; reads keep the plain transport. MASTER_SPEC Section 162.

V114 (Section 163) sync-parse fix (the long-reserved Monday fix, formerly
tracked as V107) + retry observability: the portal's stateRequest() parsed
response.json() BEFORE checking response.ok, so an empty or non-JSON body (a
proxy 502 page while a container restarts) surfaced the raw browser exception
"Failed to execute 'json' on 'Response': Unexpected end of JSON input" inside
the State sync banner. The body is now read as text and parsed defensively;
empty or unparseable bodies become the same readable StateRequestError as any
other failing response ("HTTP 502 - the server did not return data (it may be
restarting)."), and parseable responses behave identically. The V113 save-rpc
retry now also logs one warn line per gateway blip ("Supabase gateway blip;
retrying state request") so the backend's timeout frequency is measurable per
day instead of anecdotal. Renumbered from the reserved V107 to V114 to keep
PLATFORM_VERSION monotonic after V108-V113 shipped in the meantime.
MASTER_SPEC Section 163.

V115 (Section 164) mobile: the WR screen shows when the work was technically
completed. The ExecutionHub completion banner gains a "Technically completed:
<date time>" chip next to Recorded Time, and the mobile completion flow now
stamps the WR record's CompletedAt field (the shared-schema analytics
lifecycle field, previously only seeded and preserved but never written by
the app): fresh completions show their exact stamp, records completed before
this change fall back to their last "78%" activity entry, so existing WRs
display their timestamp too. Web app code unchanged; ships through the same
build-cloud deploy (the mobile PWA is served from the portal's /mobile/).
Mobile V38 -> V39. MASTER_SPEC Section 164.
V116 (Section 165) live checklist visibility: mobile single-WR delta sync + web
live-watch polling. Mobile: portal-sync.ts gains getKnownRevision() and
pushWorkRequestDelta() (POST { revision, delta } with one changed work request plus
mobileMutationIds bookkeeping - a few KB instead of the full ~3 MB state); the engine's
syncAfterChanges(wrId) uses that fast path only when online, a revision is known, the
pending queue holds only WR_UPDATE/WR_ASSIGNMENT mutations for that one WR and no photos
for it; any failure (409/network/validation) falls back to the existing full sync, queue
kept PENDING until confirmed. Offline behavior unchanged. Web: cafm-store.tsx gains a
refcounted setLiveWatch() - while a watcher component (WRChecklistReview,
WRActivityTimeline, TechnicianStepExecution) is mounted, the same cheap revision
fast-path poll runs every 1000 ms instead of 2500 ms, so a technician's Yes/No answer
shows on the leader's screen within 1-2 s. Zero server route changes (Stage B delta
protocol from Section 96 reused as-is). Tests: 6 new V116 cases in portal-sync.test.ts
pass; the 14 pre-existing suite failures (WP-7) are unchanged. Mobile V39 -> V40.
MASTER_SPEC Section 165.
V117 (Section 166) delta fast-path robustness (fix for "answers not syncing after an
app update"): the per-site known revision is now persisted to syncMetadata on every
successful sync and reloaded on app start, so pushWorkRequestDelta is usable immediately
after a reload/SW update instead of waiting for the first full ~3 MB GET to finish on a
loaded backend; and a 409 from the delta POST now retries once with the fresh revision
carried in the error body instead of falling back to the full sync. SyncRequestError now
carries the parsed error body. Tests: 7 V116/V117 delta cases pass; the 14 pre-existing
WP-7 failures are unchanged. Mobile V40 -> V41. MASTER_SPEC Section 166.
V118 (Section 167) delta fast path bootstraps without a stored revision: when the app has
no known revision for the site (fresh session after an update, before any full sync ever
succeeded), the single-WR delta POST goes out with revision 0; the route's 409 reply
carries the server's current revision and pushWorkRequestDelta retries once with it. So
the first checklist answer after an update uploads as a small delta instead of waiting
for a full ~3 MB GET that times out at 60s on a loaded backend. On success all same-WR
PENDING queue items are marked SYNCED (superseded by the latest payload), matching the
full path's coalescing. Tests: 7 delta cases pass (incl. the revision-0 bootstrap);
14 pre-existing WP-7 failures unchanged. Mobile V41 -> V42. MASTER_SPEC Section 167.
V119 (Section 168) live-refresh hardening + sync debug logging. Diagnosis from the field
(web popup took 1-2 min, banner "HTTP 500 site 02-ESOC"): the mobile delta push itself
worked ("1 changes sent"), but when the revision changes every watching web tab fires a
full ~3 MB state GET at once; on the loaded Nano those reads 500 (statement timeout) and
the 1s live-watch poll retried them in a herd, making the backend worse. Web now backs
off poll failures with jitter (1s/2.5s base, doubling to a 30s cap) and logs every event
([cafm-sync HH:MM:SS] lines: revision changes, full-state applies with counts, backoff
steps, live-watch on/off; per-poll unchanged lines at debug/verbose). Mobile logs the same
way: delta push ok (from/to revision, bytes, ms), 409-retry, fast-path skip reasons, and
per-request method/status/bytes/ms at debug. New lib/sync-log.ts on web, syncLog in
sync-delta-push on mobile. No protocol change. Tests: 7 delta cases still pass, 14
pre-existing WP-7 failures unchanged. Mobile V42 -> V43. MASTER_SPEC Section 168.
V120 (Section 169) equipment move asks about its work requests. Moving an equipment
item to a different room in the details panel (Save with changed building/floor/room)
now asks what to do with its open referencing work requests before writing: exactly
three options, no cancel - move them with the equipment (default), leave them in the
old room, or decide per WR (inline checkbox list, all checked, up to 5 candidates;
above 5 a count with Move all / Leave all plus an expandable individual list). No
prompt when the location is unchanged or no open WR references the equipment, so the
old behavior is identical there. Terminal WRs (27/29/100) are never listed or touched.
A moved WR gets the new bl_id/LevelName/RoomCode (+ legacy levelName/roomCode),
ProblemLocation "bl / level / room", and one log Activity entry ("Location updated to
... because equipment ... was moved"), same field handling as the RoomRegistry
decommission wizard. Equipment + moved WRs are written in ONE setData behind the
existing concurrent-edit guard; the equipment keeps its usual change-description log.
New lib/equipment-move.ts (pure helpers) and
components/modules/equipment/EquipmentMoveWrPrompt.tsx; EquipmentRegistry.tsx only
wires state + modal. The RoomRegistry dangling-equipment fix now routes through the
same helper, so those open WRs follow the equipment too (the decommission wizard
already asks separately and is unchanged). Verified: npm run typecheck (web-portal)
clean, check-code-health passed, CRLF intact. Mobile unchanged V43.
V121 (Section 170) CAD import wizard with metadata step + diff review (Mission B
phase 1). CadUpload is now a thin launcher for the new FloorPlanImportWizard;
the old blind upsert is gone. Wizard steps: file (upload DXF / generate sample)
-> metadata (building + floor with smart defaults from the file name and the
latest active plan; a NEW floor can be created here) -> diff review with three
panels (new rooms, default all checked; missing rooms, kept and flagged, never
silently deleted, with per-room links to the Room Registry and a display-only
"possible rename" hint via normalized-name comparison; changed rooms, area
beyond max(0.5 m2, 1%) or name differs, default checked) -> attributes for new
rooms only (code/name/area read-only; Unit + Category free text) -> review &
confirm -> ONE setData applying rooms + desks + floors + plan + audit together.
New engine lib/floor-import/ (types, code-guard = the V91 site-unique-code
guard moved verbatim, differ, apply, metadata, cad-source); each file < 150
lines. RoomSchema gains optional Unit? and MissingFromPlanAt? (shared-schema
rebuilt; rooms ride the loose records path in the route, no route change for
them). Missing rooms get MissingFromPlanAt = import time and the flag clears
when the room reappears; Room Registry gains a "Missing from latest plan" tab
plus a per-room chip (DD-MM-YYYY). CadPlanAuditEntry gains optional summary
{added, updated, flaggedMissing, desks} + renamedCodes (route.ts zod extended,
backward compatible); the audit entry for an import carries the counts.
Desks are still replaced per floor; the previous active plan becomes superseded
and the new one active. Verified: shared-schema build ok, npm run typecheck
(web-portal) clean, check-code-health passed, CRLF intact. Mobile unchanged V43.
V122 (Section 171) managed room attributes (Mission B phase 2). New persisted kind
roomCategories (records: id, siteId, label, sortOrder) riding the generic store
path exactly like eduQuestions/eduIdeas: type in lib/cafm-data.ts + ONE
records.optional() line in the cafm-state route stateSchema (strict). New admin
page /admin/room-categories (sidebar Administration > Room Categories, gated
isSiteAdmin || isSuperAdmin like edu-feedback) with add / rename / remove /
reorder and an on-demand starter seed (office, workshop, laboratory, kitchen,
toilet, corridor, storage, meeting room, technical room, sanitary).
RoomSchema gains optional SpaceType ("Floor" | "Room" | "External") - the spatial
type, deliberately NOT named Category; Unit? was added in V121. Shared-schema
rebuilt; rooms ride the loose records path so no route change for them.
LocationEditor room form gains Unit (free text with directory-style datalist
suggestions from existing room values), Category (dropdown from the managed list
with a free-text "Other" fallback so old free-string values keep working), and
Space Type; LocationsWorkbench persists all three. The import wizard's
attributes table (V121 step 3) now uses the managed list for Category when it
exists, else keeps the free-text input with existing values. Verified: shared-
schema build ok, npm run typecheck (web-portal) clean, check-code-health passed,
CRLF intact. Mobile unchanged V43.
V123 (Section 172) BIM (IFC) as second source in the same import wizard (Mission B
phase 3). The wizard's first step now offers "CAD drawing (DXF)" or "BIM model
(IFC)"; both feed the SAME diff engine, review UI and apply path. New
lib/floor-import/ifc-source.ts: a STEP text scanner (no web-ifc WASM, the V101
RoomRegistry approach extended) that extracts IfcSpace code/name, storey via
IfcRelAggregates AND IfcRelContainedInSpatialStructure, and NetFloorArea via
IfcRelDefinesByProperties -> IfcPropertySet -> IfcPropertySingleValue ->
IfcQuantityArea when the model carries it (bundled models do not). Model files:
runtime uploads via /api/bim-models (reusing the bridge's fetchIfcBuffer with its
IndexedDB cache), bundled models via /bim/<bl_id>.ifc.gz + gunzipBytes; the UI
states clearly when no model file is available for a building. SnapshotRoom's
NetAreaM2/Polygon are now optional (BIM delivers area only when present, no
polygon); the differ only compares areas when both sides have one. BIM imports
keep the floor's desks (replaceDesks=false) and store no CAD plan; the audit
entry action is "bim-imported". PolygonSource enum gains "BIM" (RoomSchema
extended; Registry chips display it generically). Offline parser rehearsal on the
real bundled models: 02-S_V1 -> 275 spaces across 8 storeys (Ground Floor: 29
rooms), S01-BL-2 -> 213 spaces across 29 storeys; unknown floor throws. Verified:
shared-schema build ok, typecheck (web-portal) clean, check-code-health passed,
CRLF intact. Mobile unchanged V43.
V124 (Section 173) dual area values with explicit conflict decision (Mission B
phase 4, closes the import system). RoomSchema gains optional CadAreaM2?,
BimAreaM2? and AreaSource? ("CAD" | "BIM" | "Manual") beside the chosen
NetAreaM2; shared-schema rebuilt; rooms ride the loose records path so no route
change. On import each source stores its own measured value (CadAreaM2 for DXF,
BimAreaM2 for IFC when the model carries NetFloorArea); the chosen NetAreaM2
follows the V91-era convention by default - CAD wins while the floor has an
active plan, else BIM - but ONLY while AreaSource is undefined: an explicit user
decision is never silently overwritten, and the conflict UI re-appears whenever
a stored source value changes again in a later import. New lib/floor-import/
areas.ts (areaConflict with tolerance max(0.5 m2, 1% of larger), applyAreaDecision,
chooseNetAreaByConvention), rehearsed offline: 10 vs 12 conflicts, 100 vs 100.4
agrees, 100 vs 102 conflicts, convention picks CAD with active plan else BIM.
LocationEditor shows the conflict box (Use CAD / Use BIM / manual m² -> sets
NetAreaM2 + AreaSource, persisted by LocationsWorkbench) plus the current area
source label; the Room Registry row shows an "area <value> · <source>" chip and
the same CAD/BIM/manual choice inline. Verified: shared-schema build ok, typecheck
(web-portal) clean, check-code-health passed, CRLF intact. Mobile unchanged V43.
V125 (Section 174) room identity fix - the rooms_pkey incident class made
impossible. Room codes are unique per SITE (DB PK rooms_pkey = site_id +
room_code); one shared module lib/room-identity.ts (roomCodeConflictMessage,
duplicateRoomMessage, roomsPkeyConflictMessage) gives every layer the same
readable message: "Room code X is used both in <bl> / <floor> and in <bl> /
<floor>; room codes must be unique across the whole site."
1. Server guard: validateSite in app/api/cafm-state/route.ts rejects any incoming
   state (full POST and delta merge result) with a duplicate room code per
   site, BEFORE the save, as a readable 422 (other validation failures stay 400
   field keys).
2. Error surfacing: supabaseRequest (lib/server/database.ts) now keeps the
   rooms_pkey error body on the thrown error (same detection pattern as the
   revision conflict), and the POST catch translates it via
   roomsPkeyConflictMessage using the state about to be saved - a real DB 23505
   surfaces with the readable message, not a generic 500.
3. Web editor guard: validateLocationForm (lib/locations.ts, used by
   LocationEditor for create AND rename via LocationsWorkbench) now enforces
   room-code uniqueness against ALL rooms of the site and names the existing
   room's building/floor.
4. Import wizard guard: buildFloorImportApply (lib/floor-import/apply.ts) scans
   the result rooms per site on EVERY apply path and throws the readable
   message; FloorPlanImportWizard catches it and refuses the whole import
   (nothing written). The V91 prefix guard still runs first.
5. Client observe check: cafm-store scans data.rooms per site on every push and
   world apply; a poisoned local draft logs console.error loudly AND shows a
   non-blocking amber banner with the codes and locations (V112 observe
   pattern), instead of a silent retry storm.
6. No repo test pattern exists for the route/rooms (web-portal has no route
   tests), so per the brief the manual scenarios are: (1) create/rename a room
   with a code that exists on another floor -> readable refusal naming the
   collision; (2) import a DXF whose codes exist elsewhere in the site -> wizard
   prefixes (V91) or refuses, never poisons; (3) after a day of use, no more
   rooms_pkey 500s in the Supabase logs.
Offline-rehearsed room-identity.ts: per-site duplicate detected with the exact
message, other sites unaffected, rooms_pkey body translated to the same message
(code extracted from the Key (site_id, room_code) detail), non-pkey errors
untouched. Verified: npm run typecheck (web-portal) clean, check-code-health
passed, CRLF intact (cafm-store 681 <= 685 legacy limit). Mobile unchanged V43.
V126 (Section 175) delta read - the 1-2 second promise without buying anything.
The V116 write-side delta had no read mirror: every watcher re-read the full
~3 MB state when the revision changed. Now:
1. Server change log: one row per successful save (revision -> changedKinds,
   changedWrIds, deletedWrIds), capped at the last 200 revisions per site,
   pruned on write, stored OUTSIDE the strict state schema next to the
   revision. Storage: disk/temporary backends keep a sidecar
   cafm-sync-log.json; the Supabase backend uses the new dedicated table
   cafm_sync_log proposed in scripts/supabase-v126-sync-log.sql (house SQL
   rules: idempotent, one transaction, RLS on/no policies, service_role-only
   grants, rollback notes, 9a/9b/9c verification; REHEARSED offline on
   embedded PostgreSQL 18.7, ALL 10 PASS; NOT pasted - until then the route
   probes the table once and falls back to an in-memory per-instance log, and
   clients fall back to the full GET, which is always safe).
2. Route: GET /api/cafm-state?since=N returns { revision, state: null, delta }
   (changedKinds/changedWrIds/deletedWrIds + changed WR rows + small whole
   collections <= 64 KB, complete flag) when the client's revision is inside
   the contiguous log window; older-than-window, first load, or incomplete
   deltas return the full state exactly as today. The X-CAFM-Revision unchanged
   fast path is untouched. POST appends the log entry best-effort after every
   successful save (full and delta merges). Write path, envelope validation and
   the strict stateSchema are unchanged.
3. Web client: the poll/live-watch GET passes since=<known revision>; a
   complete delta patches the local world (lib/sync-delta-read.ts:
   applyDeltaToState merges WR rows by id, replaces small collections);
   [cafm-sync] lines now carry bytes so delta vs full is measurable.
4. Mobile: the idle poll (drainable === 0) passes since too and applies the
   delta to the local stores via lib/sync-delta-read.ts (changed WR rows put,
   deleted removed, small collections replaced; revision persisted to
   syncMetadata); app start keeps the full GET; the V116 push path is
   untouched. Tests: 3 new V126 delta-read cases in portal-sync.test.ts pass
   (delta applied with zero full GETs; incomplete delta -> full GET fallback;
   first load -> full GET); the 12 remaining failures are the pre-existing
   WP-7 memory-db shim gap (tx.store.index), unchanged. Mobile V43 -> V44
   (version.ts + sw.js cache prefix cafm-mobile-v44; build-cloud regenerated
   dist + public/mobile). Verified: check-code-health passed (cafm-store kept
   at 683 <= 685), web typecheck clean, mobile type-check shows only the
   pre-existing TableColumns TS2307, CRLF intact.

V127 (Section 176) sync control - the administrator's freeze and reload lever.
The 500-loop incident class (a poisoned tab hammering /api/cafm-state) had no
off switch. Now a control record per site plus one global ("*") record lives
OUTSIDE the state save pipeline, next to the revision, same storage seam as
the V126 change log:
1. Server record { siteId, mode: normal|readonly|reload, reloadEpoch, message,
   updatedAt, updatedBy, history (cap 50) } in lib/server/sync-control.ts.
   Storage: disk/temporary backends keep a sidecar cafm-sync-control.json;
   the Supabase backend uses the new dedicated table cafm_sync_control
   proposed in scripts/supabase-v127-sync-control.sql (house SQL rules:
   idempotent, one transaction, RLS on/no policies, service_role-only grants,
   rollback notes, 9a-9k verification; REHEARSED offline on embedded
   PostgreSQL 18.7, ALL 11 PASS; NOT pasted - until then the route probes the
   table once and falls back to an in-memory per-instance record, always
   safe). A site's effective control is its own record, else the global one,
   else normal.
2. Every /api/cafm-state response (GET full/unchanged/delta, POST, and every
   error body) carries syncControl { mode, reloadEpoch, message }. GET and
   POST refresh the control right after backend resolution, before the
   V94/V126 fast paths.
3. POST in readonly mode is refused with 409 "Maintenance mode: editing is
   paused by the administrator: <message>"; reads continue untouched.
4. A reloadEpoch increase (mode "reload" always bumps it) makes every client
   run the V93 reload flow exactly once per epoch: web discards the local
   draft keys and reloads (one-time "Resynced by the administrator" banner);
   mobile deletes PENDING syncQueue/photoQueue entries, drops the known
   revision (next poll = full GET) and raises a toast.
5. Admin UI: Administration > Sync Control (SuperAdmin only, enforced again
   server-side via the actor registry): scope select incl. ALL SITES (*), mode
   radio, message, window.confirm spelling out the effect, stored-records
   overview and the per-scope audit trail (latest first, cap 50). API:
   GET/POST /api/cafm-sync-control (new route, outside the state pipeline so
   it works exactly when saves are broken).
6. Web client: lib/sync-control.ts owns the storage-key prefixes (single
   source of truth for cafm-store), the per-site control cache
   (useSyncExternalStore) and the reload apply; cafm-state-request.ts attaches
   the envelope control on every ok response, pre-checks POST readonly
   locally with the same 409 message; components/common/SyncControlAlerts.tsx
   renders the readonly banner + resync notice (and now hosts the V125
   room-conflict banner, keeping cafm-store at 679 <= 685).
7. Mobile: lib/sync-control.ts (applyResponseSyncControl/applyMobileSyncControl,
   seen epoch in syncMetadata "reloadEpoch:<site>"); portal-sync.ts response
   schema carries syncControl, applies it before even the unchanged fast path,
   pre-checks POST readonly, and never retries a maintenance 409. Mobile
   V44 -> V45 (version.ts + sw.js cafm-mobile-v45; build-cloud regenerated).
   portal-sync.ts kept at 590 <= 600 by delegating to lib/sync-control.ts.
Verified: check-code-health passed, web typecheck clean, mobile type-check
shows only the pre-existing TableColumns TS2307, portal-sync tests 11 pass /
12 pre-existing WP-7 shim failures (unchanged), build-cloud ok, CRLF intact.
Manual scenarios for Gregor: (1) set Read-only -> every device refuses saves
with the maintenance banner within one poll cycle (1-15s), reads continue;
(2) Force reload -> every open tab/device discards drafts and resyncs once,
with the resync banner/toast; (3) a poisoned tab is healed by Force reload;
(4) the audit trail records every change with actor and timestamp.

V128 (Section 177) Snowdon Towers showcase moves to its own demo site 03-DEMO.
Building S01-BL-2 (Autodesk Snowdon Towers HVAC showcase) left production
02-ESOC because its short room codes (308, 309 confirmed; the other seed codes
had been remapped to 10-digit ones by an earlier migration) collide with the
02-S_V1 BIM room codes under the per-site (site_id, room_code) law, and 37-ish
demo entities polluted production lists. The demo now lives fully intact in
the new closed-enum site 03-DEMO:
1. shared-schema: "03-DEMO" added to PLATFORM_SITE_IDS (SITE_LABELS
   "03-DEMO - Demo & Training", SITE_CITIES virtual), LEGACY maps untouched;
   dist rebuilt (npm run build). Site selectors, ALL_SITES and
   seedAccessProfiles pick it up automatically; mobile needed NO change
   (site lists are PLATFORM_SITE_IDS-driven, seeding goes through
   seedSiteData), so mobile stays V45.
2. snowdon-seed.ts: withSnowdonShowcase now seeds ONLY into 03-DEMO
   (requestedSite-aware guard) and never into 02-ESOC; idempotence and the
   sb-building-seed code coordination are intact. New SNOWDON_SEED_SIGNATURE
   export (stable keys: room code OR name+level, asset IfcGlobalIds, WR ids,
   freeze id) plus removeSnowdonShowcase(data, site); the old
   stripSnowdonSeedFromSource is now the 02-ESOC-only defensive strip wired
   into the scopeData chain - it drops EXACTLY the seed signature from a saved
   02-ESOC state (resurrection trap closed: the seed can never re-create
   Snowdon in 02-ESOC) and never touches legacy content.
3. scripts/move-snowdon-to-demo-site.cjs (one-off, DRY-RUN default, --apply
   saves both sites through the state API with preflight backups of BOTH
   states into cafm-state-backups; offline rehearsal via --state-file/--out-dir;
   idempotent): moves every remaining S01-BL-2 entity (legacy rooms, assets,
   WRs, freezes, schedules, desks, missionEvents, cifmPeople, onboarding,
   audit campaigns/findings/inspections) into 03-DEMO with site fields
   retargeted and remapped seed room codes re-pointed; COPIES the PM blueprints
   referenced by moved schedules (+ active Mechanical ones) so validation and
   the seed's PM orders work; bootstraps 03-DEMO via seedData+scopeData, merges,
   then re-runs scopeData so the showcase re-seeds with collision-free
   equipment codes. The seed signature itself is stripped from 02-ESOC and
   regenerated in 03-DEMO. BIM model needs no change: resolveModelFile falls
   back to bundled public/bim/S01-BL-2.ifc.gz by building id for any site.
4. Step 0 scan (read-only, on the freshest local copy of live 02-ESOC,
   revision 115): S01-BL-2 = 1 building, 14 floors, 18 rooms (12 seed + 6
   legacy S01-B2-*), 62 equipment (10 BIM-linked + 52 legacy), 6 WRs,
   2 freezes, 16 PM orders, 10 bimElementLinks, plus mission/cifm/onboarding/
   audit references; 02-S_V1.ifc.gz has 275 IfcSpace codes; intersection with
   live S01-BL-2 codes = {308, 309} - the definitive blocked-rooms list for the
   later import mission. Post-move counts: 02-ESOC rooms 394 -> 376,
   equipment 536 -> 474, WRs 784 -> 778, zero S01-BL-2 references remain.
5. Offline rehearsal against a copy of the live state (script --apply
   --state-file): ALL 22 CHECKS PASS - strip removes exactly the seed
   signature and nothing else; 03-DEMO regenerates building + 12 IFC-bound
   rooms + 10 BIM-linked assets + 10 links + 5 demo WRs + seed freeze + 10 PM
   orders while the 6 legacy rooms / 52 legacy assets / 6 WRs / legacy freeze
   / 6 PM orders move with all references intact; post-move 02-ESOC has zero
   S01-BL-2 references; two scope passes re-create nothing in 02-ESOC and
   keep the showcase in 03-DEMO; bundled IFC resolves for 03-DEMO; room-code
   uniqueness, users rule, governance, sanitize and the full scopeData chain
   pass on both states; second run is a no-op.
Verified: check-code-health passed, shared-schema build + web typecheck
clean, mobile type-check shows only the pre-existing TableColumns TS2307
(mobile untouched, V45), build-cloud ok, CRLF intact. No Supabase SQL was
needed (new site id is handled on demand by the state pipeline).

V129 (Section 178) sync reliability - sync log insert fix, live-watch coverage,
immediate mobile push, delta apply value fix. Root cause of the live 11:20-12:00
incident (found by code trace + embedded-PG repro, /tmp/v97-rehearsal/step0-v129.cjs):
route.ts fired appendSyncLog without await and sync-log.ts caught every error and
latched supabaseLogAvailable="no" on ANY failure - so ONE transient blip (the
11:54 concurrent-save 500 window) permanently switched the instance to the
in-memory log: cafm_sync_log froze at max revision 158 while revisions 159-162
were served as deltas from memory (exactly the observed count=3/max=158
contradiction). Additionally supabaseRequest maps 409->null and the upsert never
checked it (silent skip), and the log write had no retry unlike the save path.
1. Sync log insert fix (lib/server/sync-log.ts): the table is now the PRIMARY,
   VERIFIED path - appendSupabaseLog retries gateway blips (supabaseRequestWithRetry),
   treats a null (409) upsert result as a failure, and re-selects the row to verify
   it exists before trusting the write. Only definitive errors (table missing /
   permission denied) latch the probe off; transient errors log at ERROR level and
   set a degraded flag - the in-memory ring buffer keeps serving and the next write
   retries the table (no more permanent silent fallback). Every /api/cafm-state
   response now carries syncLogMode ("supabase"|"memory") in the body and the
   X-CAFM-SyncLog header as the visible degraded-mode marker. Rehearsed on embedded
   PG against the exact V126 schema: ALL 8 PASS (healthy writes verified in PG;
   one 500 -> loud error + memory serves 157-159 + next healthy writes reach PG;
   409-upsert is a loud failure, not silent; dropped table latches off loudly).
2. Live-watch coverage: PMWorkRequestPopup (WR Details Popup, all tabs incl.
   Checklist) now registers the V116 live-watch watcher on mount, so an open WR
   view means 1s polls and the delta log line carries liveWatch: true.
   Rehearsed: ALL 5 PASS (idle ~2500ms, live ~1000ms, refcounted, ON/OFF lines).
3. Immediate push on mobile answer (App.tsx): checklist answers/WR edits now fire
   engine.syncAfterChanges immediately - the 700ms setTimeout debounce (throttled to
   ~1 min in a locked/backgrounded phone) is gone. Queue + conflict handling
   unchanged; no continuous background polling added.
4. Delta apply value fix (D.4): the sync layer was correct (applyDeltaRead replaces
   the whole WR row - new regression test in portal-sync.test.ts passes: answer
   VALUE + previousValue + lastCorrectedBy all update on the second client); the bug
   was UI: MobileChecklist copied wr.ChecklistResults into useState once, so the
   "Corrected by" line (read from the live prop) updated but the displayed value did
   not. Fixed by adopting remote ChecklistResults when they differ from the local
   baseline (local edits update the baseline on save, so nothing is clobbered).
5. cafm-store.tsx: the delta log line now captures the pre-apply revision, so
   from/to are honest (from no longer equals to).
6. In-app sync event log (mobile): new lib/sync-events.ts ring buffer (last 20
   events: time, level, message, data); syncLog() mirrors into it; MobileDrawer's
   sync section shows a collapsible "Sync log" - phone debugging without DevTools.
7. Rename wording (lib/room-identity.ts, single source): when the conflicting room
   is on the same floor, the message now says the code is already used by another
   room on this floor (naming it) instead of repeating the same location twice.
Mobile V45 -> V46 (version.ts + sw.js cafm-mobile-v46; build-cloud regenerated).
Verified: check-code-health passed, web typecheck clean, mobile type-check shows
only the pre-existing TableColumns TS2307, portal-sync tests 12 pass / 12
pre-existing WP-7 shim failures (unchanged; the new V129 D.4 regression passes),
build-cloud ok, CRLF intact. No Supabase SQL needed (table exists and is healthy).

V130 (Section 179) PostgREST empty-body upsert fix. Live V127 evidence: every
POST /api/cafm-sync-control returned 500 in the browser, yet every control write
landed (mode=normal at 13:06:55, freeze/reload/audit all worked) - because
supabaseRequest() ends with response.json() on ANY 2xx, and real PostgREST
answers a `Prefer: resolution=merge-duplicates,return=minimal` upsert with 201
and an EMPTY body, so response.json() threw "Unexpected end of JSON input" and
the route turned that into a 500 AFTER the row was written. Both upsert callers
were affected: sync-control.ts writeAll (live bug) and sync-log.ts
appendSupabaseLog (V129 code) - which would have made every sync-log write throw
and latch the degraded mode on deploy.
Fix (server-side only, mobile unchanged, stays V46): both upsert callers now
send `resolution=merge-duplicates,return=representation`, so PostgREST returns
the upserted row and response.json() parses fine. supabaseRequest itself is
unchanged (returning null for empty bodies would collide with the V129 rule
"null upsert result is a failure"); the prune DELETE already used the default
Prefer and is untouched.
Rehearsal (embedded PG, exact V126/V127 schemas, REAL database.ts bundled with
only fetch emulated - the gateway answers return=minimal POSTs with 201 + empty
body exactly like real PostgREST): ALL 14 PASS - R0 reproduces the live bug
(empty body -> .json() throws); R1-R8 rerun the V129 sync-log scenarios (healthy
writes verified; transient 500 loud + degraded + recovery; 409 loud; definitive
drop latches); R9 the fixed upsert succeeds with no throw and the verify
re-select passes; R10 writeSyncControl returns the record with no empty-body
throw; R11 double apply is idempotent (history grows, epoch stable in normal
mode, bumps only for reload) and the row persists in PG.
Verified: check-code-health passed, tsc clean in shared-schema + web-portal,
mobile type-check shows only the pre-existing TableColumns TS2307, build-cloud
ok, CRLF intact. No Supabase SQL needed.

V131 (Section 180) Snowdon move cross-site guard fixes + mobile photo attachment fix.
Mission A (scripts/move-snowdon-to-demo-site.cjs, rehearsed end-to-end against a
LOCAL real web-portal server with the surgery backup loaded into 02-ESOC; never
against production): the live route rejected the V128 move in four ways, all
fixed - (1) auditFindings/auditInspections/auditImports validate campaignId per
site, so a cross-building audit campaign now STAYS in 02-ESOC with S01-BL-2
removed from buildingIds and is COPIED to 03-DEMO under the same id (only a
Snowdon-only campaign moves, cascading all its findings/inspections/imports);
(2) terminal PMs (100/27) are pinned by wr-governance (cannot be removed from a
site nor created in another), so they stay frozen in 02-ESOC and are reported -
only non-terminal WRs move; (3) the 03-DEMO seed's showcase PM orders collided
with 02-ESOC's remaining ScheduleIds, so every cross-site PMS id is renumbered
above the global max (00288-00297 in the rehearsal) and deep-remapped; (4) write
order flipped (stripped source POSTed first, demo second) with a ROLLBACK that
re-POSTs the original source if the demo write fails - rehearsed by sabotaging
the demo POST. Copied blueprints keep being renumbered above the GLOBAL CB max
(CB-0429..CB-0437 in the rehearsal). Rehearsal results: R1 PASS (zero S01-BL-2
refs left in 02-ESOC except the 4 pinned terminal PMs), R2 PASS (demo POST ok),
R3 PASS (demo showcase intact: 19 rooms / 62 equipment / 7 WRs / 16 PMS / 10 BIM
links), R4 PASS (rollback restored the source, demo untouched), R5 PASS (no
cross-site CB-prefix or PMS collisions, all references remapped), R6 PASS (zero
_-prefixed keys POSTed), and a second --apply run is an idempotent no-op.
Mission B (mobile photo attachments): an end-to-end repro against the local
route proved Attachments survive the full POST, delta POST, GET ?since= delta and
full GET, and the web portal renders them (PMDocumentsPanel, WRActivityTimeline);
the "V131 photo attachment regression" test in
apps/mobile-app/src/lib/portal-sync.test.ts locks the behavior (passes; the 12
WP-7 failures in that file are pre-existing and untouched).
Verified: check-code-health passed, tsc clean in shared-schema + web-portal,
mobile type-check shows only the pre-existing TableColumns TS2307, vitest 13
passed / 12 pre-existing WP-7 failed (the V131 test passes), build-cloud ok,
CRLF intact. No Supabase SQL needed. Mobile V46 -> V47 (sw.js cafm-mobile-v47).

V132 (Section 181) sync performance and conflict safety. Live evidence 06-12 (UTC):
every save rewrote the full ~3 MB state through /rpc/cafm_save_state (phone delta
pushes of 11 KB took 26-37 s; a web comment push ran ~50 s then 500 on a Supabase
520; 55P03 lock timeouts and gateway 504s from concurrent full-state saves); the
409 conflict path in cafm-store waited a FIXED 200 ms and re-pushed with no jitter,
cap or console line (livelock storms 22:07-22:31); mergeUserEdits auto-heal could
silently drop a server-side photo attachment; and the mobile delta fast path fell
back to the full sync for photos or a second WR.

1. SERVER per-collection save split: the route diffs stored vs next state (the sync
log diff) and lib/server/partial-save.ts POSTs /rpc/cafm_save_state_partial with
only the changed kinds; workRequests goes as p_wr_rows/p_wr_deleted (per-row upsert
by (site_id, wr_id), seq preserved) instead of the ~2 MB array. The new RPC
(scripts/supabase-v132-partial-save.sql - REHEARSED OFFLINE on embedded PG with the
full V44..V127 chain, applied twice, 12/12 PASS; NOT pasted, Gregor pastes after the
push) merges stored kinds, appends the cafm_sync_log row in the SAME transaction
(ON CONFLICT DO NOTHING + prune 200), delegates to the UNCHANGED 4-arg
cafm_save_state (revision guard + advisory lock + per-kind skip-unchanged), then
applies the WR rows - all atomic. Deploy-safe both ways: unknown-arg 404 on a legacy
DB falls back to the classic full save (rehearsed: R1b). V129/V130 supabaseRequest
rules untouched (409-null-is-failure, return=representation); only a status marker
was added to the 404 error. Rehearsal R1: one comment save -> rpc body 5.5-10 KB
(was 3.1 MB), p_blocks empty + 1 wr row, revision +1, sync_log row present.
2. WEB conflict safety (lib/conflict-backoff.ts + cafm-store.tsx): jittered
   exponential backoff 500 ms * 2^n +/- 50% capped at 10 s, retry cap 8 then the
   existing stuck banner escalates, and ONE [cafm-sync] console line per conflict
   (attempt + delayMs). Rehearsal R2: delay shape/cap verified; two simulated
   clients racing the real route converge (one 409 -> backoff -> reload -> retry),
   both edits land, no livelock.
3. MOBILE delta widening (offline-engine.tryDeltaPush + sync-delta-push): all queued
   WR_UPDATE/WR_ASSIGNMENT items go in ONE delta POST (server deltaPayloadSchema
   already takes the array, applySyncDelta merges by WR_ID), and pending photos ride
   inside the WR rows (Attachments + ChecklistResults photoPaths, same shape as the
   full path). Photo-only WRs and non-WR mutations keep the full-sync fallback.
   Regression tests in portal-sync.test.ts (multi-WR+photo one-payload push, fallback
   skip) pass; the two obsolete V116 "full sync when photo/other WR queued" tests
   were rewritten to the new behavior. Rehearsal R4: two WRs + photo -> one 16-19 KB
   POST, queue drained, mutation ids stored.
4. MERGE photo-safety (lib/state-merge.ts): LOCKED DECISION - a dirty local WR keeps
   winning the auto-heal merge, but Attachments are UNIONED server-wins (server-side
   attachment wins on id conflicts); used in both mergeWorkRequests and mergeUserEdits.
   Rehearsal R3: client A pushes an attachment, client B merges from a pre-attachment
   base with a dirty comment -> merged WR carries BOTH, and the attachment survives
   on the server after B's push.
R5: oversized kind (>64 KB) -> buildStateDelta complete=false -> route serves the
full state (client full-GET fallback); oversized RPC still rejected atomically with
the unchanged 413 Stage-B message. R6: gateway 504 blip -> one bounded retry, save
ok, exactly one sync_log row; committed-then-504 -> 409 to the client, no double
apply. R7: 409-null on the sync_log upsert -> loud error + syncLogMode=memory,
recovers to supabase on the next good write. R8: every upsert POST still carries
return=representation (V130 empty-201 rule intact).
Verified: check-code-health passed, tsc clean in shared-schema + web-portal, mobile
type-check shows only the pre-existing TableColumns TS2307, vitest 15 passed / 12
pre-existing WP-7 failed, build-cloud ok (mobile bundle V48 + cafm-mobile-v48),
CRLF intact. No Supabase write was run; scripts/supabase-v132-partial-save.sql is
rehearsed and ready for Gregor to paste AFTER the push.

V133 (Section 182) read-side split, true partial save, timeouts, 409 rebase, sync
visibility. Live evidence 07-12 (UTC): the V132 partial RPC still CARRIED OVER every
absent kind and delegated to the 4-arg full save, so the DB still read/wrote the full
~3 MB state per save (gateway 504 blips 07:40/07:42); every request (1 s live-watch
polls, 15 s mobile polls, every push) loaded the full state, so a phone answer took
~60 s to appear on web; web pushes were silent on success AND on hang (no AbortSignal,
no timeout, pg_advisory_xact_lock could queue a site forever); and a 409 retry loop
that never re-read/rebased livelocked into the stuck banner at 08:23-08:24.

1. DB: scripts/supabase-v133-partial-save.sql rewrites cafm_save_state_partial to write
   ONLY the kinds present in p_blocks itself, in ONE transaction: try-lock
   (pg_try_advisory_xact_lock, 55P03 "cafm save lock busy" instead of queueing),
   revision guard, per-kind typed/blob writes (absent kinds untouched), per-WR
   p_wr_rows/p_wr_deleted upserts, the sync_log row in the same txn, revision bump.
   NO delegation on the partial path; the legacy 4-arg cafm_save_state is untouched.
   Attribution: cafm_sync_log gains actor/source columns (add-if-not-exists, existing
   rows backfill 'unknown'/'legacy') and the RPC takes p_actor/p_source WITH DEFAULTS
   'unknown' so the deployed V132 route keeps working before/after the paste. Idempotent,
   service_role-only EXECUTE. NOT pasted - Gregor pastes AFTER the V133 push. Rehearsed
   offline on embedded PG (full V44..V132 chain + this file applied twice, 9a-9d +
   16 behavioral + 3 ACL checks, ALL PASS).
2. ROUTE read-side: lib/server/state-cache.ts - per-instance in-memory cache keyed by
   the revision signature (one cheap /cafm_site_revision query per request; single
   Render instance documented). V126 wire semantics unchanged (unchanged envelope,
   in-window delta, out-of-window full). noteSiteSaved adopts the new revision after a
   successful save. Timeouts: every Supabase call gets AbortSignal.timeout
   (CAFM_SUPABASE_TIMEOUT_MS, default 120 s - long enough for the legacy big RPC); the
   single 502/503/504 retry and the V129 409->null rule are unchanged; lock-busy maps
   to a clean retryable 503, a timeout to a clean 504. appendSyncLog now runs AFTER a
   successful save so the RPC's attributed row wins. One [cafm-save] line per successful
   write (site/actor/source/rev/kinds/wrs/bytes/ms), [cafm-save-conflict] per refused
   save, and the failure line gains site+rpc+ms (lib/server/save-log.ts).
3. WEB store: every push logs start / "push slow, still waiting" at 15 s / "push ok"
   with duration+revision (lib/push-visibility.ts); on 409 the store re-reads (delta
   in-window else full), rebases pending edits via the auto-heal merge WITHOUT baseline
   (server-wins Attachments union, dirty-WR kept), logs "rebased onto revision N,
   retrying" and only then retries - never re-sends at the same revision
   (lib/conflict-rebase.ts); a success response that fails processing is UNKNOWN ->
   re-read, never re-push; "already on the server" changes are detected on the re-read
   and pending is cleared without double-saving. V132 jittered backoff stays for pacing.
4. MOBILE: X-CAFM-Client: mobile header (source attribution); the delta fast path
   rebases on 409 via sync-rebase.ts (re-read, 3-way merge, drop already-landed WRs,
   adopt the revision without POST when all landed); one-line drawer events for every
   poll ("poll: unchanged", "delta read applied (from,to,N wrs)", "full sync",
   "queue drained") with actor+revision. 15 s poll (60 s after failures) unchanged.
   Mobile V48 -> V49 (sw.js cafm-mobile-v49).

Rehearsal (real dev route + mini-PostgREST gateway + embedded PG, V44..V133 schema):
V132 R1-R8 re-run ALL PASS; V133 R9-R15 ALL 36 PASS - R9 true partial (only changed
kinds hit the DB, absent kinds byte-identical, one attributed sync_log row), R10 delta
read with zero block reads on a warm cache + unchanged/out-of-window paths identical,
R11 hung gateway -> one clean 504 at ~8 s, next save NOT blocked, R12 push visibility
lines, R14 409 rebase incl. repeat-fire convergence and the invisible-success case
(alreadyOnServer, no duplicate POST), R15 attribution web/mobile/legacy + [cafm-save]
lines verbatim, R13 mobile poll lines present.

Verified: check-code-health passed, tsc clean in web-portal, mobile tsc shows only the
pre-existing TableColumns TS2307, vitest 15 passed / 12 pre-existing WP-7 failed,
build-cloud ok (mobile bundle V49 + cafm-mobile-v49), CRLF intact. No Supabase write
was run; scripts/supabase-v133-partial-save.sql is rehearsed and ready to paste AFTER
the push.

V133 (Section 182) read-side split, true partial save, timeouts, 409 rebase, sync
visibility. Live evidence 07-12 (UTC): the V132 partial RPC still CARRIED OVER every
absent kind and delegated to the 4-arg full save, so the DB still read/wrote the full
~3 MB state per save (gateway 504 blips 07:40/07:42); every request (1 s live-watch
polls, 15 s mobile polls, every push) loaded the full state, so a phone answer took
~60 s to appear on web; web pushes were silent on success AND on hang (no AbortSignal,
no timeout, pg_advisory_xact_lock could queue a site forever); and a 409 retry loop
that never re-read/rebased livelocked into the stuck banner at 08:23-08:24.

1. DB: scripts/supabase-v133-partial-save.sql rewrites cafm_save_state_partial to write
   ONLY the kinds present in p_blocks itself, in ONE transaction: try-lock
   (pg_try_advisory_xact_lock, 55P03 "cafm save lock busy" instead of queueing),
   revision guard, per-kind typed/blob writes (absent kinds untouched), per-WR
   p_wr_rows/p_wr_deleted upserts, the sync_log row in the same txn, revision bump.
   NO delegation on the partial path; the legacy 4-arg cafm_save_state is untouched.
   Attribution: cafm_sync_log gains actor/source columns (add-if-not-exists, existing
   rows backfill to 'unknown'/'legacy') and the RPC takes p_actor/p_source WITH DEFAULTS
   'unknown' so the deployed V132 route keeps working before/after the paste. Idempotent,
   service_role-only EXECUTE. NOT pasted - Gregor pastes AFTER the V133 push. Rehearsed
   offline on embedded PG (full V44..V132 chain + this file applied twice, 9a-9d +
   16 behavioral + 3 ACL checks, ALL PASS).
2. ROUTE read-side: lib/server/state-cache.ts - per-instance in-memory cache keyed by
   the revision signature (one cheap /cafm_site_revision query per request; single
   Render instance documented). V126 wire semantics unchanged (unchanged envelope,
   in-window delta, out-of-window full). noteSiteSaved adopts the new revision after a
   successful save. Timeouts: every Supabase call gets AbortSignal.timeout
   (CAFM_SUPABASE_TIMEOUT_MS, default 120 s - long enough for the legacy big RPC); the
   single 502/503/504 retry and the V129 409->null rule are unchanged; lock-busy maps
   to a clean retryable 503, a timeout to a clean 504. appendSyncLog now runs AFTER a
   successful save so the RPC attributed row wins. One [cafm-save] line per successful
   write (site/actor/source/rev/kinds/wrs/bytes/ms), [cafm-save-conflict] per refused
   save, and the failure line gains site+rpc+ms (lib/server/save-log.ts).
3. WEB store: every push logs start / "push slow, still waiting" at 15 s / "push ok"
   with duration+revision (lib/push-visibility.ts); on 409 the store re-reads (delta
   in-window else full), rebases pending edits via the auto-heal merge WITHOUT baseline
   (server-wins Attachments union, dirty-WR kept), logs "rebased onto revision N,
   retrying" and only then retries - never re-sends at the same revision
   (lib/conflict-rebase.ts); a success response that fails processing is UNKNOWN ->
   re-read, never re-push; "already on the server" changes are detected on the re-read
   and pending is cleared without double-saving. V132 jittered backoff stays for pacing.
4. MOBILE: X-CAFM-Client: mobile header (source attribution); the delta fast path
   rebases on 409 via sync-rebase.ts (re-read, 3-way merge, drop already-landed WRs,
   adopt the revision without POST when all landed); one-line drawer events for every
   poll ("poll: unchanged", "delta read applied (from,to,N wrs)", "full sync",
   "queue drained") with actor+revision. 15 s poll (60 s after failures) unchanged.
   Mobile V48 -> V49 (sw.js cafm-mobile-v49).

Rehearsal (real dev route + mini-PostgREST gateway + embedded PG, V44..V133 schema):
V132 R1-R8 re-run ALL PASS; V133 R9-R15 ALL 36 PASS - R9 true partial (only changed
kinds hit the DB, absent kinds byte-identical, one attributed sync_log row), R10 delta
read with zero block reads on a warm cache + unchanged/out-of-window paths identical,
R11 hung gateway -> one clean 504 at ~8 s, next save NOT blocked, R12 push visibility
lines, R14 409 rebase incl. repeat-fire convergence and the invisible-success case
(alreadyOnServer, no duplicate POST), R15 attribution web/mobile/legacy + [cafm-save]
lines verbatim, R13 mobile poll lines present.

Verified: check-code-health passed, tsc clean in web-portal, mobile tsc shows only the
pre-existing TableColumns TS2307, vitest 15 passed / 12 pre-existing WP-7 failed,
build-cloud ok (mobile bundle V49 + cafm-mobile-v49), CRLF intact. No Supabase write
was run; scripts/supabase-v133-partial-save.sql is rehearsed and ready to paste AFTER
the push.

V134 (Section 183) DB truth, field-level timestamped edits, pure-mirror cache. Live
evidence 07-12 (UTC): the V133 per-instance state cache diverged from the DB and
served reads - a phone pushed six revisions (206-211) that the DB does NOT contain
(whole-table scans find nothing) while web AND mobile displayed them; 18 ghost
V105-test FJs reached the DB via Gregor's own web pushes after a failed ESA-tester
save leaked them into the route cache; one web comment push carried 283-285 KB with
wrs=7 (six rider WRs the browser never edited). Gregor's locked model is now the
law: small field-level edits with ms timestamps go to the DB; the DB applies them in
order; devices fill from the DB. VALUE fields last-writer-wins by SERVER RECEIVE
time (device clocks advisory tiebreaks only); LIST fields (Activity, Attachments,
QA entries...) UNION never replace. The V132 whole-record same-WR LWW is superseded.

1. CACHE = PURE MIRROR (data-loss fix): lib/server/state-cache.ts may be written ONLY
   from (i) a confirmed DB read and (ii) a save the DB confirmed (PostgREST success,
   V130 return=representation rule). Never from an incoming payload, never on a
   failed save; after ANY failed save (409/5xx/timeout) invalidateStateCache() drops
   the cache so the next read re-hydrates from the DB. Save-time diffs run against
   DB-confirmed state only. Property proven in R16/R17: wiping the cache never changes
   what clients see, except removing ghost data.
2. SYNC LOG TRUTH: scripts/supabase-v134-sync-log-truth.sql (idempotent, SAME 9-arg
   signature so the deployed V133 route works before/after the paste, service_role-
   only EXECUTE, NOT pasted - Gregor pastes AFTER the V134 push): the partial RPC now
   computes cafm_sync_log.changed_wr_ids/deleted_wr_ids from the ACTUAL row diffs
   (RETURNING + IS DISTINCT FROM), never from the payload's claims; a no-op save
   writes no ids. The route's fallback append uses resolution=ignore-duplicates so
   the RPC's in-transaction truth row is never clobbered. Rehearsed offline (embedded
   PG, applied twice, 7/7 PASS incl. no-op -> '[]', delete RETURNING, conflict
   rollback).
3. FIELD PATCHES (web): lib/wr-patches.ts - the store pushes buildPatchDelta() output:
   per-WR field patches (changed value fields + ms timestamps + list appends) for the
   DIRTY WRs only; whole records only for locally created WRs. A comment push is one
   patch, 296 bytes in rehearsal (was 283 KB, wrs=7 -> wrs=1), riders never flushed.
4. SERVER MERGE BY TIMESTAMP (both envelopes): the route translates delta.wrPatches AND
   whole records in delta.workRequests (mobile V49 fast path, wire unchanged - no
   mobile release) into patch sets stamped at server receive time and runs
   applyWrPatches: value fields LWW by receive order, list fields UNION by stable id
   (Attachments keep the V132 server-wins rule), no-op patches leave the row untouched.
   A mobile whole-record push can no longer wipe another device's comment/photo.
5. V133 INTACT: push visibility lines, 409 rebase + atomic success registration,
   AbortSignal timeouts, [cafm-save]/[cafm-save-conflict] lines, attribution, V126 wire
   semantics, V129 409-null, V130 return=representation, single 502/503/504 retry.
   Mobile NOT touched (server-side translation only) - stays V49 / cafm-mobile-v49.

Rehearsal (real dev route + mini-PostgREST gateway + embedded PG, full V44..V134
schema): R16-R21 ALL 20 PASS (cache purity on failed save, leak kill, race replay
with field patches + repeat-fire + mobile whole-record union, KB-scale wrs=1 payload,
sync-log truth incl. no-op) and R22 = the V133 R9-R15 suite re-run ALL 36 PASS plus
the V126 conditional-GET semantics (unchanged/delta/full). SQL rehearsal 7/7 PASS.

Verified: check-code-health passed, tsc clean in web-portal + shared-schema, mobile
tsc shows only the pre-existing TableColumns TS2307 (mobile code untouched),
build-cloud ok, CRLF intact. No Supabase write was run;
scripts/supabase-v134-sync-log-truth.sql is rehearsed and ready to paste AFTER the
push.

V134.1 (Section 183 post-release hotfix) 409 rebase and client merge hotfix. WEB-
PORTAL ONLY - mobile stays V49 / cafm-mobile-v49, no SQL, no Supabase change. Live
evidence 07-12 ~11:50Z: a web push at base 227 got 409, the rebase merge threw
(state-merge baseline throw, swallowed in conflict-rebase) so revision.current never
advanced and every retry re-sent at base 227 until the cap -> stuck banner (a DEAF
browser: the phone comment, proven in the DB at rev 227, never displayed). A second
push right after push-ok also reused base 227. And one comment push measured 212,678
bytes because the WHOLE fjNotifications collection (100+ records) rode the delta.

1. REBASE CONVERGENCE: after any 409 the store re-reads (delta in-window else full),
   merges with the new V134 semantics (item 3), adopts revision + acknowledged +
   pending base, logs 'rebased onto revision <n>, retrying', and retries at the NEW base -
   a same-base retry is a bug (rehearsal detector fails the suite on any). A rebase
   that cannot complete fails LOUD (visible warn naming the stale base) instead of
   silently looping; the conflict cap stays as the bounded safety valve.
2. SUCCESS REGISTRATION: the push success handler adopts the returned revision and
   clears pending atomically before any other push is scheduled; a response-
   processing throw = UNKNOWN outcome -> next attempt re-reads, detects already-
   saved, clears pending without duplicating (verified against the real V134 route
   response shape).
3. CLIENT MERGE = V134 SEMANTICS (state-merge.ts): the baseline throws are GONE -
   mergeUserEdits never throws on concurrent changes. Dirty non-WR fields overlay
   the server copy; a dirty WR keeps the local edit with ALL list fields UNIONED by
   stable id (Attachments keep server-wins); the dirty WR is re-pushed as field
   patches and the server receive-time LWW is the final arbiter. The stuck banner
   is reserved for genuine 400/401/403/422.
4. PAYLOAD DIET PART 2: record-shaped collections (fjNotifications et al.) travel
   as collectionRecords - changed records only, upsert/append by id - never the
   whole collection; the server (applyDeltaPatches) applies appends. Rehearsal on a
   site with 150 notification records: comment push = 512 bytes (was 212,678),
   [cafm-save] wrs=1, exactly one record appended in the DB. V126 wire semantics +
   V130 return=representation unchanged.

Rehearsal (real dev route + mini-PostgREST gateway + embedded PG, full V44..V134
schema): R23 rebase convergence (409 -> rebased line -> retry at N+1, BOTH comments
in DB, zero same-base retries), R24 success registration (second push at adopted
N+1; processing-throw -> already-saved detected, no duplicate POST), R25 merge
semantics (no throw, unions, overlay), R26 payload diet (512 B, append applied,
conditional GET/delta unchanged) - ALL 15 PASS. R27 regression: V133 R9-R15 ALL 36
PASS and V134 R16-R22 ALL 20 PASS unchanged.

Verified: check-code-health passed, tsc clean in web-portal + shared-schema, mobile
untouched, build-cloud ok, CRLF intact. No Supabase write, no SQL file.

V135 (Section 184) live battery script (test autonomy) + typed-DB stage 1
(work_requests + deleted_work_requests fully typed). WEB-ONLY + repo script + SQL
file; mobile stays V49, zero client changes, wire byte-identical.

1. LIVE BATTERY SCRIPT (scripts/cafm-battery.mjs, named repo script, health-check
   clean, no deps): runs against the LIVE public API (/api/cafm-state) only - no
   service key, no Supabase. Modes probe / battery / clean, each printing exactly
   ONE fenced pasteable report block. probe is strictly read-only (revision,
   per-kind counts, GET latency ms, conditional-GET unchanged vs stale behavior,
   test-string family search). battery runs tests A-E with its OWN marked records
   (cafmBatteryScript tag + "SCRIPT TEST" description + strict synthetic WR_ID in
   2026990000-2026999999, never remapped, never colliding with real allocations):
   A comment patch push (bytes+ms+rev+re-read verify), B fresh-base second push,
   C legacy V49 whole-record push (list union, comment survives), D concurrent
   patch+legacy race (both land, rev +2 exactly, zero list loss), E same-field
   sequential later-wins + different-fields concurrent both survive; a same-base
   retry detector (must stay 0) and two named sync_log SQL placeholders in the
   report. clean deletes exactly its own tagged records via deletedWrIds.
   Config: --url/--site/--token or CAFM_API_BASE_URL / CAFM_SITE_ID /
   CAFM_SYNC_TOKEN. Actor headers X-CAFM-Person "CAFM Test Script",
   X-CAFM-Actor-Id cafm-battery-script, X-CAFM-Client script.

2. TYPED-DB STAGE 1 (scripts/supabase-v135-wr-typed.sql, written NOT pasted,
   idempotent, ONE transaction, backup tables RLS-blocked V49-style, rollback notes
   at top, verification queries 9a-9h): all 45 remaining jsonb-only fields of
   work_requests + deleted_work_requests become typed columns (jsonb for
   array/object keys per the V55-V58 lesson, text/numeric/boolean for scalars;
   105 columns total). cafm_wr_json / cafm_dwr_json rebuild the wire JSON from
   typed columns only; the cafm_blocks view WR/DWR branches use them; both save
   paths (legacy 4-arg cafm_save_state skip-guards, 9-arg partial upsert + V134
   truth WHERE via to_jsonb-minus-shadow) write typed columns only. data jsonb is
   renamed to the shadow cafm_wr_data_legacy / cafm_dwr_data_legacy, still written
   on every save, dropped in the NEXT batch. Deploy-order safe (same signatures).
   Read path: known keys from typed columns ONLY; the shadow is read solely as an
   escape hatch for catchall keys outside the known universe (post-paste extras are
   never dropped); a pre-commit key guard ABORTS the transaction if any stored blob
   has unknown keys. Revokes all from anon/authenticated (+ default privileges),
   grants service_role CRUD on the two live tables only.

3. JSON-STAYS POLICY (law, MASTER_SPEC Section 184): JSON remains BY DESIGN for
   config maps (auditAssurance, featurePermissionOverrides), version
   counters/watermarks (blueprintHighWatermark, featureMatrixVersion, pmModelVersion,
   pmsOrderHighWatermark), ephemeral dedupe (mobileMutationIds) and object-shaped
   bimElementLinks. Every other kind is scheduled for typed migration in later
   batches (census order: locations, people/RBAC, PM/scheduling, audits/QA,
   fjNotifications). Adding a new jsonb-truth kind requires changing Section 184
   first.

Rehearsal (real dev route + mini-PostgREST gateway + embedded PG, fresh clone of
the live-shaped v132 replica): R28 battery green offline (probe read-only, A-E PASS,
clean removes only own records). R29 typing: 21/21 PASS - raw sha-256 of ALL kinds
byte-identical pre/post migration (jsonb canonicalizes key order; absent keys stay
absent, nulls stripped), typed-vs-shadow audit 0 mismatches, idempotent 2x, 40001
rollback intact, revoke-repro (anon/authenticated zero grants after re-run),
service_role CRUD ok, backups blocked, sparse record OK, key guard fires, typed
column wins over shadow for known keys, extra-key passthrough works, PostgREST wire
read 200 with sha == PG view. R30 regression on the migrated replica: V133 R9-R15
36/36, V134 R16-R22 20/20, V134.1 R23-R27 15/15, battery green.

Verified: check-code-health passed, typecheck clean in web-portal + shared-schema +
mobile (pre-existing TableColumns note), build-cloud ok, CRLF intact. No push, no
Supabase write, SQL file only.

V135.1 (Section 184 hotfix) WR typed-DB key universe: dual-casing alias pairs
levelName/roomCode. SQL file only (scripts/supabase-v135-wr-typed.sql updated in
place; the failed live paste rolled back cleanly, so this file stays the single
source). No code changes; mobile stays V49.

- Key universe 103 -> 105 keys (all array occurrences byte-identical, alphabetical).
- levelName/roomCode share the typed columns level_name/room_code, PascalCase-first
  coalesce on write (cafm_wr_row) and backfill; camelCase-only rows are rescued.
- New pre-commit casing guard aborts on both-casings-with-different-values (names
  table, pair, count). Key guard message now names offending keys + counts.
- Wire builders emit BOTH casings from the one coalesced column when not null.

Rehearsal: fixtures a-f PASS (incl. aborts d/e with exact guard messages, idempotent
2x, route round-trip both casings); R29 21/21; R30: V133 36/36 + V134 20/20 +
V134.1 15/15 + battery A-E PASS on the migrated replica.

Verified: check-code-health passed, typecheck clean, build-cloud ok, CRLF intact.
No push, no Supabase write by Code.

V136 (Section 185) concurrent-save black hole: mitigation + observability. WEB-ONLY;
no SQL, no schema change, mobile stays V49 (sw.js untouched), shared-schema
untouched (no rebuild needed).

- scripts/cafm-battery.mjs: pushWithRebase now also retries transient 503/504 and
  fetch-level network errors (~2 s wait, fresh base re-read, max 3 per push plus
  the 6-attempt rebase loop); report adds "transient retries (503/504/network): N"
  + per-rescued-push lines; same-base-retry invariant stays 0.
- route.ts: phase tracker (control-read / state-load / save-rpc) replaces the
  hardcoded rpc field in the "Could not persist CAFM state" line; line gains
  phase + phaseMs. Client responses unchanged. Line cap held at 665 by moving
  logic into the new module and collapsing comments.
- lib/server/save-guard.ts (NEW): createPhaseTracker, saveRpcTimeoutMs
  (CAFM_SAVE_RPC_TIMEOUT_MS default 45000 clamped [1000, general]), per-site
  in-process save queue (acquireSiteSave/withSiteSaveQueue, CAFM_SITE_SAVE_QUEUE_MS
  default 60 s, clean 503 on wait expiry, release in finally incl. error paths).
  DB try-lock remains the authority; queue is trigger removal, not correctness.
- database.ts + partial-save.ts: save RPCs (partial + legacy cafm_save_state
  fallback) get signal AbortSignal.timeout(SAVE_RPC_TIMEOUT_MS); reads keep the
  general CAFM_SUPABASE_TIMEOUT_MS (120 s default).

Rehearsals R31-R35 (offline stack + fault-injection gateway): 16/16 PASS;
R34 regression: V133 36/36, V134 20/20, V134.1 15/15, V135 R29 21/21.
Root cause of the black hole remains OPEN by design; the phase line will name it.

Verified: check-code-health passed, typecheck clean in web-portal, build-cloud ok,
CRLF intact. No push, no Supabase write, no SQL file changed, mobile untouched.

V137 (Section 186) 409 rebase silent null fix (wedge replay livelock). WEB-ONLY;
no SQL, mobile stays V49.

- conflict-rebase.ts: rebaseAfterConflict can never return null silently anymore -
  unusable first read (incomplete delta / unchanged envelope / null base) falls
  back to a FULL GET (same as the V126 poll fallback) with a "falling back to full
  read" log line; if even that fails/yields nothing it THROWS a naming error
  (base revision, unchanged flag, delta completeness, cause attached) so the
  V134.1 loud catch logs it. applyConflictRebase simplified (no null path).
- cafm-state-request.ts: StateRequestError carries responseBody (parsed error body).
- conflict-backoff.ts + cafm-store.tsx: ConflictBackoff.next(revision, error)
  logs serverRevision when the 409 body carries one (both 409 shapes parse safely).
- Nothing else moved: V132 backoff+cap+banner, V133 convergence, V134/V134.1
  merge, V126 wire, V129/V130 rules, V135/V136 server untouched.

Rehearsals: R36-R39 9/9 (old bundle reproduces the silent-null bug; new code fixes
it; loud FAILED on total read failure; both 409 shapes logged safely). R40:
V133 36/36, V134 20/20, V134.1 15/15, V135 R29 21/21, V136 R31-R35 16/16, battery
green. check-code-health + typecheck + build-cloud ok, CRLF intact. No push.

V137.1 (Section 186 hotfix) fj notification composite-key merge + save-rejection
surfacing. WEB-ONLY; no SQL; mobile stays V49.

- wr-patches.ts: COLLECTION_KEYS per-kind identity (fjNotifications -> wrId+recipient,
  others keep id); new upsertRecordsByKeys (replace on key match, newest createdAt
  wins); used by server applyDeltaPatches AND client buildPatchDelta. Same
  (wrId,recipient) with a different id now REPLACES - the wedged edit lands, no SQL
  repair needed (the PK held).
- database.ts: save-RPC 409 is conflict-null only when the body says so; any other
  save-RPC PostgREST error (4/5xxxx code, any HTTP status) throws with body +
  saveRejected attached. Non-save 409s keep the null rule (sync-log upsert intact).
- route.ts: saveRejected -> 409 "Save rejected by the database: <SQLSTATE> <msg>" +
  details, log line [cafm-save-rejected] with sqlstate + constraint. Line cap held.
- stuck-change.ts + cafm-store.tsx: databaseRejectionReason + staleSaveEscalation
  (mid-save 409 without revision >=2 attempts) = PERMANENT banner with the server's
  reason, no conflict loop. Real 549 conflict path unchanged (V137 convergence).

Rehearsals R41-R46 all green (incl. exact live repro R41, forced 23505 surfacing
R44, R46: V133 36/36, V134 20/20, V134.1 15/15, R29 21/21, R31-35 16/16, R36-39 9/9,
battery A-E + clean). check-code-health + typecheck + build-cloud ok, CRLF intact.
No push, no SQL.

V138 Section 187: mobile V50 release and schema drift repair. MOBILE-ONLY fix; no SQL;
never pushed.

- Mission 0 (evidence): the V49 phone wedge ("The portal returned invalid synchronization
  data.") is NOT caused by SatisfactionSurveyRecordSchema - the full dissatisfaction
  record parses cleanly. The rejecting fields are BaseWorkRequestSchema's required
  `CreatedBy` (work-requests.ts:258) and `Activity[*].actorName/actorRole` (:418-419):
  the server route stores WR records loosely (catchall), so phone-flushed FJs arrive with
  created_by NULL and some Activity entries lack actorRole; one such record rejects the
  whole workRequests array in the phone's z.custom(safeParse). Reproduced offline on a
  live-state copy: 9/787 WRs rejected by the strict schema, all on those two fields;
  schema source identical between the V49-release commit (0f6907f/V133) and HEAD - the
  drift is data-side (V134-V137.1 write path), not schema-side.
- apps/mobile-app/src/lib/live-work-request.ts (NEW): normalizeLiveWorkRequest fills only
  the drifted fields, then the full strict schema runs; liveWorkRequestSchema +
  firstWorkRequestIssue + syncParseError (names the first offending WR in the console).
- portal-sync.ts: workRequestSchema = liveWorkRequestSchema; parse-failure branch throws
  syncParseError(data, parsed). 600-line cap held. IndexedDB name/stores/queue format
  UNCHANGED - the 7 queued items (FJs 2026000934/2026000935) survive the update + flush.
- Release: MOBILE_APP_VERSION V49->V50, sw.js cache cafm-mobile-v49->v50 (both LF),
  PLATFORM_VERSION -> V138. build-cloud exports the V50 bundle to public/mobile.
- Drift size honestly: zero compile errors (mobile/shared-schema sources byte-identical
  to the V49 release); the whole drift is the runtime strictness mismatch. Mobile vite
  build green; web typecheck green; code-health green; build-cloud green.

Rehearsals R47-R50 on embedded PG + gateway + real route (live-shaped state): 21/21 PASS
(old schema fails the same input / new schema passes full+delta / 7-item queue flushes
with mutation-id dedupe and zero loss / wedge replay green / old schema still rejects
live truth). Web regressions re-run green: V133 36/36, V134 20/20, V134.1 15/15. Mobile
vitest unchanged vs HEAD (76 pass, 32 pre-existing env failures).

V139 Section 188 fj satisfaction survey trigger at 90 and pm follow-up exclusion.
WEB-ONLY (git diff names only web-portal files; mobile stays V50); no SQL; never pushed.

- Mission 0 finding: the live Answered dissatisfaction test record ("Test123") is on
  FJ 2026000086 (100%, Closed, NOT a PM follow-up), not on 2026000933 (absent from the
  state copy; it is the phone-created 50% follow-up of PM 2026000008 with no survey).
  197 seed 78% FJs carry old Answered records - all untouched.
- fj-satisfaction.ts: new fjSurveyDue (FJ, 90-100%, not Cancelled) drives ensureFjSurveys;
  isCompletedFj keeps 78% for display only; new collectPmFollowUpFjIds (one pass, both
  directions incl. FollowUpFJIds) excludes PM follow-up FJs from surveys at any %.
- FJWorkRequestPopup: rating-email button only when fjSurveyDue && !parentPM; new
  SatisfactionSection in the details tab renders whenever wr.Satisfaction exists (any %),
  incl. Satisfied answers (previously invisible below 78%).
- FJSatisfactionPanels: new SatisfactionSection (status/sent/stars/feedback/follow-up);
  DissatisfactionPanel keeps follow-up + reopen controls, no duplicated rating/feedback.
- rate-fj page hardened: rejects missing token (previously passed), wrong token, and
  WRs without a survey; correct-token flow and second-submission block unchanged.

Rehearsals R51-R56 on embedded PG + gateway + real route: 25/25 PASS (old code surveys at
78%, new none below 90; PM follow-ups never surveyed; token matrix; no data mutation on
fixtures AND on the live-shaped full state; visibility renders at 50%).
Regression R55: V133 36/36, V134 20/20, V134.1 15/15, battery A-E PASS + clean.
check-code-health + web typecheck + build-cloud PASS, PLATFORM_VERSION V139, CRLF intact.

V140 Section 189 fj approval step at 90 survey prompt mobile create ux and wr id allocation.
Web + mobile V51 + shared-schema; no SQL; never pushed.

- M0 finding: vanished phone FJs (2026000936-938) are absent from BOTH work_requests and
  deleted_work_requests in the live copy -> removed by a collection-replacing client
  write ~one poll after the push, not an explicit delete; enabler = naive first-fit ID
  allocation landing on reserved/deleted/seed gap IDs (web scopeData strips Snowdon seed
  WR ids 2026990001-5 on every load - verified; web allocator never reissues deleted ids).
- Unified allocation: shared-schema allocateWorkRequestId(existing, { deleted }) now
  allocates above the live+deleted high-watermark (normal cap 989999), never a gap;
  phone keeps the synced deleted ids in MEMORY (lib/deleted-wr-ids.ts, re-read every
  sync incl. delta reads); IndexedDB schema/queue format unchanged.
- M1: WR_Statuses + "Team Leader Approved" (90%) both work types; canCloseWorkRequestAt100
  now requires 90 (new tooltip texts); popup transition list 27/55/78/90/100 with the 90
  button for supervising roles (canCloseWR100 set); isWrTerminal trap fixed - transition
  buttons gate on [27,29,100] only, labor read-only intent kept; WorkRequestCards PM
  passed bucket: 90-button at 78, 100-button at 90. V139 survey at >= 90 fires on 78->90.
- M2: SurveyPromptModal at the 78->90 approval for PM follow-ups / requestor-less FJs:
  No (default on close) / person from userAccessProfiles / typed email -> idempotent
  createSurveyForRequest, Sent_Pending, rateable via rate-fj token.
- M3 (mobile V51): create FJ shows "Fast Job <id> created" toast + opens the new FJ;
  Trade selector (CLASSICAL_TRADES) saved as TradeId/TradeName; unified allocation.
  MOBILE_APP_VERSION V51, sw cache cafm-mobile-v51, PLATFORM_VERSION V140.

Rehearsals R62-R66 on embedded PG + gateway + real route: 20/20 PASS (incl. end-to-end
vanish test: flush + 5 web scope/save cycles + phone re-sync, zero loss; old first-fit
reproduces the tombstoned-gap pick). R67: V133 36/36, V134 20/20, V134.1 15/15, R29 21/21,
battery A-E PASS + clean; mobile vitest failing set identical to HEAD (pre-existing env
failures only). Health + web/mobile typecheck + schema build + vite build + build-cloud
all PASS; built bundle carries V51/v51; CRLF intact.

V141 Section 190 fj status button direction coloring and survey prompt placement.
Web-only; mobile stays V51; no SQL; never pushed.

- M1: FJ popup transition row extracted to components/modules/FJStatusTransitions.tsx
  with direction coloring (data-direction): BEHIND = amber outline + "Moves this Fast
  Job back to X%." tooltip (Cancel 27 / On Hold 55 always behind unless current),
  CURRENT = bg-blue-600 + ring + " ●", AHEAD = unchanged slate-700. All V140
  disabled/permission/tooltip rules unchanged.
- M2: SurveyPromptModal moved from the details-tab block to the popup ROOT, so the
  78->90 approval on the "Labor, parts & Completion" tab opens the prompt immediately;
  V140 trigger rule unchanged. Card 90-button is PM-only and PMs are not FJs, so no
  prompt is needed there (documented in spec Sec 190).
- PLATFORM_VERSION V141.

Rehearsals R68/R69 15/15 PASS; R70 regression V133 36/36, V134 20/20, V134.1 15/15,
R29 21/21, V139 25/25, V140 20/20, battery A-E PASS + clean (R16 false-FAIL traced to
stale rehearsal-DB marker in work_requests.activity, not code; isolated probe proved
the hung save 504s and never lands). Health + web typecheck + build-cloud PASS; CRLF
intact; diff touches only web files + docs.

V142 Section 191 overview date range filters.
Web-only; mobile stays V51; no SQL; never pushed.

- New components/common/DateRangeFilter.tsx (189 lines): header calendar icon (filled
  while active) + month-grid popup; first day click = From applied live with popup open,
  second click = To (swapped if needed) and closes, outside click with only From =
  single day, Esc keeps filter, DD-MM-YYYY text fields with the house red hint, Clear.
  Plus DateRangeFilterSummary for the filter row (compact "DD-MM-YYYY" / "from → to" + ✕).
- WRDataGrid 194 -> 221 lines: dateFilters on due/margin/created, inclusive date-only
  comparison on the ISO calendar day, empty cells hidden while active, AND-combined with
  all existing filters, onFilterCount +1 per active date filter, Excel export inherits
  via `displayed`. "sla" stays out of scope (datetime inside a label).
- PLATFORM_VERSION V142.

Rehearsals R71/R72 24/24 PASS (real grid in jsdom). R73: V133 36/36, V134 20/20,
V134.1 15/15, R29 21/21, battery A-E PASS + clean. Health + web typecheck + build-cloud
PASS; CRLF intact; mobile diff empty.

V143 Section 192 bim model storage durability uploaded model detection and copy cleanup.
Web-only; mobile stays V51; no SQL; never pushed.

- M1: uploads persist to the public Supabase Storage bucket "bim-models"
  (<siteId>/<building>.ifc.gz) via the V86 pattern (object-storage.ts gained list() and
  resolveBimModelStorage(); no local fallback - POST without a backend answers 503).
  .data/bim stays only as the lazy-migration reader (uploaded on first list sight, local
  copy kept). List merges bundled + bucket + migrated and carries a per-entry url;
  ISIZE footer kept; replace = delete+put; 200MB cap/gzip/plain-beats-gz/aliases kept.
  Route 297 -> 402 lines. Bucket-create 401/403 hint surfaces in the POST response.
- M2: RoomRegistry probes the /api/bim-models catalogue (bundled + uploaded) instead of
  HEAD /bim/, and the per-room check fetches the list entry's url (V101 DecompressionStream
  path reused); caveat + tooltip twin removed. 490 -> 498 lines. BimModelInfo gained url.
- M3: copy cleanup (strings only) in ConditionMap (false "does not render IFC" claim
  removed), FloorPlanViewer ("sample geometry, not a surveyed floor plan"),
  GroundStationsWorkspace (demo-scope + roadmap sentences removed, read-only kept).

Rehearsals: R74 16/16 PASS (durability, migration, wipe-survival, 403 hint), R75/R76
11/11 PASS (rendered RoomRegistry in jsdom), regression V133 36/36, V134 20/20, V134.1
15/15, R29 21/21, battery 7/7 + clean. Health + typecheck + build-cloud PASS; CRLF
intact; mobile diff empty; PLATFORM_VERSION V143.

V144 Section 193 maintenance coordination hub impact class outage calendar and mission conflict warnings.
Web + shared-schema; mobile stays V51 (schema flows from shared-schema, no mobile file changed); no SQL; never pushed.

- M1: PmCoordinationRecord + impactClass 0-4 (default 0) + IMPACT_CLASS_LABELS/PILL;
  workspace selector via upsertRecord+appendLog; hub pill column + impact filter;
  evaluatePmGate untouched (gate byte-identical at every class). DISCUSSION_OUTCOMES +
  "Mission_Conflict_Acknowledged".
- M2: new top-level page /coordination-hub (CoordinationHub 52 lines, LIST imports
  PmAlignmentHub as-is / CALENDAR toggle); sidebar entry with action-count badge;
  person-modules key "coordinationHub".
- M3: OutageCalendar (152 lines) month grid, item chips with impact-colored border +
  pills, mission bands by criticality, filters (search/building/trade/impact/team/gate).
- M4: detectMissionConflicts + missionConstraintSeverity in shared-schema
  mission-control.ts; hub Conflicts filter + count badge + per-row chips; workspace
  conflicts panel with Acknowledge/resolve writing missionResolutions (keyed by
  missionRef) + log. Warnings only, never blocking.

Rehearsals R77-R79 23/23 PASS (jsdom, real components), R79b real save+reload round-trip
PASS, R80: V133 36/36, V134 20/20, V134.1 15/15, R29 21/21, battery 7/7 + clean.
Health + web typecheck + schema build + build-cloud PASS; CRLF intact; mobile diff
empty; PLATFORM_VERSION V144.

V145 Section 194 door label tool building label colors and qr pdf export.
Web + shared-schema; mobile stays V51 (buildings parsed via the shared schema with strip-not-reject semantics - verified against dist, no mobile file changed); no SQL; never pushed.

- M1: BuildingSchema + optional labelColor (#RRGGBB regex); Locations admin color picker + hex field + clear (junk rejected, padding trimmed), persisted through the existing building upsert with UpdatedAt; swatch column in the buildings table; fallback #0066CC (ESA blue) when unset so legacy buildings stay printable.
- M2: NEW lib/door-labels.ts (258 lines, pure, doc factory + QR injectable): A4 portrait, one label per page - 28mm header band in the building color + white "esa" wordmark placeholder, 60pt room code, gray location line, occupants (all three stationed fields matched, sorted by displayName, bold name + gray dept/code), 26mm QR of the room code bottom-right, footer with PLATFORM_VERSION + DD-MM-YYYY; filenames DoorLabel-<room>.pdf / DoorLabels-<b>-<floor>.pdf / DoorLabels-<b>.pdf; empty rooms print without placeholder text.
- M3: RoomRegistry per-row "Door label" button + header bulk control (building + This building/This floor scope) -> single/bulk PDF, client-side only, rooms ordered basement-first then RoomCode.
- M4: semantics unchanged; line caps hold (route 664/665, cafm-store 684/685, portal-sync 594/600); no new dependencies (jspdf + qrcode.react already present).

Rehearsals: R81/R82 31/31 PASS (recording fake doc + fake QR against the real lib: band color + fallback, QR payload == room code, occupant matching/sorting, empty room, filenames, one page per label, scope + ordering), R83 25/25 PASS (16 form validation/prefill + 9 real save+reload round-trips incl. set/clear/restore byte-identical), R84: V133 36/36, V134 20/20, V134.1 15/15, R29 21/21, R77-R79 23/23, battery A-E all PASS + clean, mobile vitest unchanged (pre-existing failures identical with HEAD schema).
Health + web typecheck + schema build + build-cloud PASS; CRLF intact; mobile diff empty; PLATFORM_VERSION V145.

V146 Section 195 analytics 2 overview pm coordination and data quality tabs with svg chart kit and date range filters.
Web only; mobile stays V51 (no schema change, zero mobile files); no SQL; never pushed.

- M1: NEW components/modules/analytics/charts.tsx (267 lines): Sparkline, LineChart (multi-series, y grid, title tooltips, area fill, clickable months), DonutChart (center total, legend, clickable segments), HeatmapCalendar (12-month GitHub-style grid, today marker) - all pure SVG, no new deps; KpiCard gained only an optional sparkline prop.
- M2: NEW lib/analytics/timeseries.ts: monthlyBuckets (UTC months, created/closed/backlog/overdue + drilldowns, backlog identity exact, cancelled excluded), agingBuckets (0-7/8-30/31-90/90+), reopenStats per PM/FJ/LJ.
- M3: NEW lib/analytics/pm-compliance.ts: pmAdherence per blueprint (on-time/late/open-overdue), suppressionImpact (suppressions + Postpone_Requested/Hold_Postponed), coordinationStats (gate + impact-class distributions, mission conflicts open vs acknowledged via detectMissionConflicts).
- M4: NEW lib/analytics/data-quality.ts: per-building scorecard - junk rooms (/^9\d{9}$/), unnamed/missing-area/area-conflict rooms, equipment w/o room/category, BIM-missing rooms (catalogue-based), orphan PM schedules, people in nonexistent rooms; documented score weights; every number is a drilldown list.
- M5: NEW OverviewTab.tsx (default tab): headline KPIs + backlog sparkline, 12-month trend LineChart, status-stage Donut, aging/top buildings/top trades, activity HeatmapCalendar with metric toggle, deterministic narrative (lib/analytics/summary.ts).
- M6: NEW PmCoordinationTab.tsx: adherence table + KPI cards, gate/impact donuts, mission-conflict counts, postponed list, empty states.
- M7: NEW DataQualityTab.tsx: building selector, health-score bars, issue groups with severity + what-to-do hints + expandable lists.
- M8: page.tsx registers the 3 new tabs (Overview default) + global WR-type and created-date range filters; documented scope: range/type apply to Overview/SLA/LJ, Assets/Technicians keep building+trade only, Audits untouched.
- M9: existing five tabs, exports and V132-V145 semantics unchanged; read-only over the store; line caps hold; no new deps.

Rehearsals: R85-R88 37/37 PASS (fixtures, hand-computed), R88b live 7/7 (02-S_V1: 267 rooms, 60 junk, 62 BIM-missing vs bundled model), R89 15/15 (deterministic SVG snapshots, empty states, click->drilldown under jsdom), R90: V133 36/36, V134 20/20, V134.1 15/15, R29 21/21, R77-R79 23/23, battery 7/7 + clean, mobile vitest unchanged.
Health + web typecheck + build-cloud PASS; CRLF intact; mobile diff empty; PLATFORM_VERSION V146.

V147 Section 196 pm regulatory references and automatic equipment suspension.
Web + shared-schema; mobile stays V51 (strip-not-reject verified against dist, zero mobile files); no SQL; never pushed.

- M1: RegulatoryReferenceSchema + optional regulatoryReferences on blueprint schemas and BaseWorkRequest; copied onto generated PM WRs in pm-generation.ts; editor section BlueprintRegulatoryReferences.tsx in ChecklistBuilder; display PmRegulatoryReferences.tsx in PMWorkRequestPopup + PMDetailsPanel. No approval workflow (assessment decision).
- M2: SUSPENDING_EQUIPMENT_STATUSES = Out Of Service, In Storage, Salvaged, Disposed Of, Sold (NOT Repair / In Engineering / In Service; legacy Decommissioned normalizes to Out Of Service). Optional equipmentSuspensions on PM_Schedule; NEW pure lib/pm-equipment-suspension.ts with applyEquipmentStatusSuspensions (trigger in EquipmentRegistry save, idempotent, Activity entries) and isOccurrenceSuspended; pm-generation excludes suspended occurrences before planOccurrences and from NextDueDate advancement; existing WRs untouched + PmSuspensionBanner in the popup; suspension chip column in PmSchedulesGrid. Resume closes the window, logs missed count, moves NextDueDate to the first tick after resume - next run creates only that occurrence, no backfill.
- M3: mobile finding documented (strip-not-reject, verified).
- M4: evaluatePmGate + SmartPM byte-identical, Analytics 2.0 untouched, caps hold, no SQL.

Rehearsals: R91 5/5, R92 3/3, R93 4/4, R94 4/4 (full lifecycle incl. no-backfill resume), R95 5/5 (temporary statuses), R96 3/3 (ladder interplay byte-identical) = 25/25 PASS; R97: V133 36/36, V134 20/20, V134.1 15/15, R29 21/21, battery 7/7 + clean, mobile vitest identical to HEAD.
Health + web typecheck + schema build + build-cloud PASS; CRLF intact; mobile diff empty; PLATFORM_VERSION V147.

V148 Section 197 pms occurrence exceptions and cancelled pm restoration.
Web + shared-schema; mobile stays V51 (strip-not-reject verified against dist for occurrenceExceptions / replacesWrId / restorationReason; zero mobile files); no SQL; never pushed.

- M1: optional occurrenceExceptions ledger on PM_Schedule (moved requires newDueDate via superRefine; nothing else validated) + optional replacesWrId/restorationReason on BaseWorkRequest. No stored PMSD records - normal occurrences stay derived; latest ledger entry per occurrenceKey wins.
- M2: NEW lib/pm-restore.ts - restoreCancelledOccurrence verifies the cancelled WR (27) + cycle-key match + no existing valid replacement, then builds the replacement (allocateWorkRequestId, ORIGINAL PM_CycleKey, withCompiledScope, replacesWrId + restorationReason, Activity + "restored" ledger entry). Original cancelled WR byte-identical. Generation never regenerates cancelled PMs. pm-compliance counts per occurrence (PM_CycleKey) so a replacement counts once and the cancelled original never counts as fulfilled.
- M3: NEW lib/pm-occurrence-exceptions.ts - applyExceptionToPlan (cancelled removed before planOccurrences; moved/restored re-planned at the effective date, originalDueDate kept for identity), moveOccurrenceWithWr (unstarted WR shifted + Activity; started/completed REFUSED), cancelOccurrence (REFUSED when a WR exists), restoreCancelledOccurrence; reason mandatory everywhere. pm-generation integrates: winners keyed by effective date, WR keeps original PM_CycleKey, NextDueDate advances from the rhythm position only. UI: PmOccurrenceExceptionsModal (markers + reason + consequence preview, gate = canDefinePMSchedule) from a new Exceptions column in PmSchedulesGrid; PmRestorePanel in PMWorkRequestPopup (1 import + 1 render line, file at 599/600).
- M4: scheduling math + SmartPM byte-identical; V147 suspension composes (re-checked on both dates, always wins); caps hold; no SQL.

Rehearsals: R98 5/5, R99 5/5, R100 8/8, R101 6/6, R102 4/4, R103 3/3 = 35/35 PASS; R104: V133 36/36, V134 20/20, V134.1 15/15, R29 21/21, V147 R91-R96 25/25, battery 7/7 + clean, mobile vitest identical to HEAD.
Health + web typecheck + schema build + build-cloud PASS; CRLF intact; mobile diff empty; PLATFORM_VERSION V148.

V151 Section 198 unified fj sla engine mobile parity and server validation.
Web + shared-schema + mobile V52 + new repo script; no SQL; never pushed.

- M1: SLA engine physically moved to packages/shared-schema/src/fj-sla.ts (+ pure getSiteSlaConfigFromState), exported from the shared index; web lib/fj-sla.ts is a pure re-export facade; fj-satisfaction delegates. R105 byte-parity 9/9 + facade 9/9.
- M2: mobile V52 computes SLA offline at FJ creation (both creation sites) via NEW lib/fj-sla-mobile.ts + shared engine + synced siteContext.siteSlaConfig (fallback defaultSiteSlaConfig); populates the exact web field list (SlaTargetLabel/SlaStartAt/SlaDueAt/SlaMarginAt/DueDate/MarginDate/Urgency/UrgencyCode NORMAL/JobID). Queue format unchanged; IndexedDB unchanged; sw cache cafm-mobile-v52; MOBILE_APP_VERSION V52. R106 web/mobile equivalence 4/4.
- M4: NEW lib/server/fj-sla-guard.ts wired with one line in route.ts: fills ONLY null SLA fields on arriving FJs (never terminal 27/100/Cancelled), trusts present values (manual sacred), shape-validates with named [cafm-fj-sla] log line, never blocks; offset-aware (accepts +01:00/+02:00 match, fills with month-implied offset; machine-offset compensated - TZ-independent, R108 7/7 x2 TZ + live 9/9).
- M5: NEW scripts/cafm-fj-sla-backfill.cjs report/apply (read-only report with origin-evidence groups + plan JSON; apply = timestamped local backup + normal revision-checked POST, retry-on-409 max 3, no forceReset, nulls-only, idempotent). R109 8/8 x3 TZ + live report/apply/409.
- M6: zero analytics redesign; mobile FJs now counted in the V146 SLA tab (5/5 check).

Rehearsals: R105 9/9+9/9, R106 4/4, R107+R108 live 9/9, R108-unit 7/7 x2 TZ, R109 8/8 x3 TZ + live, M6 5/5; R110: V133 36/36, V134 20/20, V134.1 15/15, R29 21/21, V147 25/25, V148 35/35, battery A-E + clean, mobile vitest 33/75 identical to HEAD baseline.
Health + web/mobile/schema typecheck + build-cloud PASS; CRLF intact; no SQL; PLATFORM_VERSION V151.

V152 Section 201 pms integrity checks.
Web-only (brief was V149; renumbered to stay monotonic after V151); mobile stays V52 (diff empty); no SQL; never pushed.

- M1: NEW lib/analytics/pm-integrity.ts - four pure observe-only detector groups (cancelledPmOccupation, orphanedSuppressionRecords, invalidPmsReferences, staleInconsistentSchedules) with documented 30-day staleness windows, reusing pm-suppression/pm-equipment-suspension/shared-schema helpers (imported, never forked); re-exported via the analytics-engine facade.
- M2: DQ integration - 4 new DQ_WEIGHTS keys (2/1/2/1) attached as site-level `siteIssues` on DataQualityReport (per-building scoring untouched, byte-identical pre/post); DqIssueItem gained an optional observe-only drilldown link; DataQualityTab renders the site-level section with links (WR popup / Smart PM / equipment registry / locations) and CSV export gains site rows.
- M3: spec design note - V150 generation pre-flight will gate on cancelledPmOccupation + invalidPmsReferences; not wired now.

Rehearsals: R111 5/5, R112 7/7, R113 5/5, R114 5/5, R115 6/6 (reuse gates, zero writes, 9 existing DQ groups byte-identical). Regression: V147 25/25, V148 35/35, V151 R105 9/9 + R106 4/4 + R107/R108 9/9 + R108-unit 7/7 + R109 8/8 + M6 5/5, battery A-E + clean, health + typechecks + build-cloud PASS, CRLF intact. PLATFORM_VERSION V152.

V153 Section 202 automatic unattended pm generation.
Web-portal only; mobile stays V52 (diff empty); no SQL; no new scripts/; never pushed.

- M1: NEW lib/pm-auto-generation.ts - PmAutoGenerationSettings schema + pure planAutoPmGeneration (disabled / already-ran per UTC day / blocked via the V152 pmIntegrityGroups pre-flight on cancelledPmOccupation + invalidPmsReferences / ready building next exactly like the manual persist with rephasePmAssignments + validateBlueprintFamilies, then stamping lastRunDate+lastResult), plus canAutoGenerate + runAutoGenerationOnce (one commit, failures abandoned unstamped). DemoData.pmAutoGeneration (optional, strip-safe) + server stateSchema field (route.ts one appended field, still 664 lines); live round-trip verified. generatePMWorkRequests wrapped, never modified.
- M2: NEW components/modules/PmAutoGenerationAgent.tsx mounted in useApp.tsx inside CafmStoreProvider (+2 lines, 91 total) - piggyback-only triggers, canGeneratePM_WR gate, no timers.
- M3: Smart PM tab 3 "Automatic generation" panel (SuperAdmin/SiteAdministrator client-side gate like /sla-settings, client-side until V180) with status line + Data Quality link; saves via persist().
- M4: manual generation byte-identical.

Rehearsals: R116-R124 24/24 (throttle/rollover/loop-safety, pre-flight blocks, throw safety, parity vs direct horizon call, permission gate, conflict abandonment, strip-safety, change-log). Regression: V147 25/25, V148 35/35, V151 R106 4/4 + R107/R108 9/9, V152 R111-R115 28/28, battery A-E + clean, health + typecheck + build-cloud PASS, CRLF intact. Reported-not-fixed: diffCollection modes quirk suppresses workRequest.created entries; blueprint-bound meter-based schedules generate on the blueprint rhythm in horizon mode. PLATFORM_VERSION V153.

V154 Section 203 module access control.
Web-portal only; shared-schema/src untouched; mobile stays V52 (diff empty); no SQL; never pushed.

- M1/M2: NEW components/common/ModuleAccessGate.tsx mounted in the page file of all 13 previously unguarded module pages (locations, floor-plans, bim-viewer, equipment, desk-reservations, smart-pm, technical-audits, audit-assurance, scheduler, mission-control, coordination-hub, import-export, analytics); the 4 pre-guarded workspaces untouched.
- M3: PERSON_MODULE_CATALOG + changeLog entry (18 total) + gate on /change-log; /admin and out-of-scope routes deliberately not revocable.
- M4: useWorkRequestsQueue enforces workRequests.readAll - without it the PM/FJ/LJ queues are scoped to AssignedUserIds/CreatedBy of the active person (deny-wins; SuperAdmin passes); banner in WorkRequestsWorkspace. Drift note: brief's AssignedToUserId exists only on LJ gates - implemented with the real AssignedUserIds field.
- M5: People Directory "Access…" per-person action deep-links to the exceptions editor with the person preselected (initialPerson prop, tri-state editor unchanged).

Rehearsals: R125-R131 30/30. Regression: V147 25/25, V148 35/35, V151 R106 4/4 + R107/R108 9/9, V152 28/28, V153 24/24, battery A-E + clean, health + typecheck + build-cloud PASS, CRLF intact. Honest limit: client-side enforcement only until V173 identity; sync token still returns full site state. PLATFORM_VERSION V154.

V155 Section 204 webgl crash hardening.
Web-portal only; mobile stays V52 (diff empty); shared-schema untouched; no SQL; no new scripts/; no new dependencies; never pushed.

- M1: BIMViewer.tsx 741 -> 771 (net +30, cap 800) - exported probeWebglSupport plain-canvas probe run BEFORE any THREE object; try/catch around new THREE.WebGLRenderer; webglUnavailable state swaps the viewer container for a rose fallback panel ("3D viewing is unavailable ... check chrome://gpu").
- M2: NEW app/error.tsx segment boundary - friendly card with message + digest + Reload + Ctrl+F5 hint, full error to console.error.
- M3: NEW app/global-error.tsx root boundary with its own html/body + Reload.
- M4: NEW components/common/ChunkRecovery.tsx mounted once in useApp.tsx AppProvider (+2 lines, 93 total) - ChunkLoadError/"Loading chunk"/"Failed to fetch dynamically imported module" -> ONE sessionStorage-guarded reload per 30 s (flag cafm-chunk-reload-at), unrelated errors ignored.

Rehearsals: R132-R137 21/21 (probe unit, renderer-throw fallback, segment boundary, global boundary, chunk-recovery once-per-30s, grep gates incl. CRLF + no-deps + mobile/schema/scripts empty). Regression: V147 25/25, V148 35/35, V151 R106 4/4 + R107/R108 9/9 live, V152 28/28, V153 24/24, V154 30/30, battery A-E + clean PASS, health + typecheck + build-cloud PASS, CRLF intact. Honest limits: the 17-12 crash root cause (GL_VENDOR=Disabled) is an environment/IT problem - the app now degrades gracefully instead of crashing, live verification on that laptop pending; the storage-quota warning on the same laptop is the separate known issue, still open. PLATFORM_VERSION V155.

V156 Section 205 pm content access control.
Web-portal only; mobile stays V52 (diff empty); shared-schema untouched; no SQL; no new scripts/; never pushed. Renumbered from the brief's V155/Section 204 because the WebGL brief landed first as V155/Section 204.

- NEW lib/pm-content-access.ts: PM_VIEW_CATALOG (2), PM_TAB_CATALOG (8), resolvePmViews / resolvePmTabs / isPmTabEditDenied (all deny-only), usePmContentAccess() hook, and TABS + STATUS_CHOICES moved out of the popup (popup 599 -> 598, hard cap 600).
- WorkRequestsWorkspace: pmView.queue/pmView.hub filter the switcher, denied current/deep-linked view falls back to the first allowed view, both denied -> no-access card (module allowed), hub->open-WR with queue denied opens the popup on the hub.
- PMWorkRequestPopup: pmTab.* filter the tab nav + initialTab fallback + activeTab clamp; pmTabEdit.* renders the tab read-only (fieldset/assign/SLA/docs/checklist-executor/follow-up gated) plus a belt-and-braces updateWorkRequest guard (alert "This tab is read-only for you."); grants are no-ops; SuperAdmin never restricted.
- PersonPermissionExceptions: new "Preventive Maintenance content" section, 18 deny-only two-state keys (346 -> 380), saved with updatedBy/updatedAt.

Rehearsals: R138-R143 38/38 (views, all 8 tab keys, edit denial incl. write-guard + store untouched, precedence, exceptions UI persist, grep gates). Regression: V147 25/25, V148 35/35, V151 R106 4/4 + R107/R108 9/9 live, V152 28/28, V153 24/24, V154 30/30, V155 21/21, battery A-E + clean PASS, health + typecheck + build-cloud PASS, CRLF intact. Honest limits: client-side only until V173 identity; sync token still returns full site state; mobile unaffected at V52; details-tab installation flag bypasses updateWorkRequest so it is gated at the prop. PLATFORM_VERSION V156.

V157 Section 206 IndexedDB site cache for the web portal (21-12-2026).

The portal moves per-site snapshots, revisions and draft metadata to IndexedDB with verified migration, ordered writes, stale-tab protection and site-scoped discard. Sync Control can inspect local JSON sizes and pending status on demand. Mobile stays at V52. The shared schema, server API and database are unchanged.

Local verification passed 28/28 storage tests and 15/15 integration scenarios in each of Chrome 159 and Edge 159 using a simulated server. Code health, typecheck and the cloud build passed. Verification on the affected laptops is still pending.
