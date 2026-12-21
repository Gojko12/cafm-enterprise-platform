# Master System Specification: Enterprise CAFM, SmartPM & Workplace Platform (Google Cloud & Firebase Stack)

## 1. System Overview & Target Architecture
Build a full-stack, enterprise-grade Computer-Aided Facility Management (CAFM) and Preventive/Corrective Maintenance (SmartPM) platform consisting of a Responsive Back-Office Web Portal (for administrators, planners, and managers) and an Offline-First Mobile Application (for field technicians and QA inspectors).
- Frontend (Web & Mobile): Next.js (Web) + Flutter (Mobile).
- Backend & Offline Database: Google Firebase (Cloud Firestore with native offline persistence enabled, or Firebase Data Connect with Cloud SQL PostgreSQL + local SQLite sync for relational queries).
- Serverless Business Logic: Firebase Cloud Functions (TypeScript/Python) for bulk PM generation, DWG/BIM parsing, automated SLA/status calculations, and scheduled tasks.
- Storage: Google Cloud Storage for Firebase (equipment manuals, attached documents, DWG/DXF files, IFC/BIM models, and compressed inspection photos).
- Authentication & Security: Firebase Authentication with Custom Claims for granular Role-Based Access Control (RBAC).
- Analytics & Reporting: Native in-app interactive BI dashboards (charts, KPIs, pivot tables) backed by BigQuery Firebase Extension and Looker Studio / Power BI connector.

## 2. Spatial Hierarchy, DWG Room Area Extraction & BIM Integration
### 2.1 Location Hierarchy
- Three-Tier Structure: Building (bl_id, Name, Address, GPS Coordinates) -> Floor (LevelName, Floor Number, Gross Area in m2, associated 2D Floor Plan DWG/SVG) -> Room (RoomCode, Name, Room Category/Usage, Net Area in m2, Department/Cost Center).
- Cascading Filtering: Selecting a Building filters available Floors; selecting a Floor filters available Rooms; selecting a Room filters Equipment and Work Requests. Choosing a Room or Floor first automatically resolves and populates the parent Floor and Building.

### 2.2 Automated DWG Parsing & Interactive 2D Floor Plans
- DWG/DXF Upload & Area Extraction: Administrators upload CAD files (.dwg or .dxf) per Floor. A backend Cloud Function (using ezdxf / LibreDWG converter) parses closed polylines on designated room boundary layers and text/attribute tags (RoomCode), automatically calculating each room's exact net area in m2 and updating the Room records in the database.
- Interactive 2D Map Viewer: Convert DWG floor plans into interactive vector layers (SVG/GeoJSON/Canvas). Users can click any room polygon on the floor plan to view room metadata (m2, assigned equipment, active Work Requests, or desk availability) and visually highlight rooms with overdue WRs in red/orange.

### 2.3 BIM (Building Information Modeling) Integration
- 3D IFC Model Viewer: Support uploading and rendering .ifc (Industry Foundation Classes) 3D models per Building/Floor using an embedded WebGL/Three.js (web-ifc) canvas.
- Bidirectional Asset Linking: Map IFC GlobalId / Tag properties directly to EquipmentCode and RoomCode in the database. Clicking an HVAC unit, switchgear, or sensor in the 3D BIM viewer opens its Equipment profile, maintenance history, and active Work Requests.

## 3. Equipment (Asset) Management & QR Code Workflows
### 3.1 Equipment Registry
- Core Attributes: EquipmentCode (unique system ID, e.g., 0000000001), LocalEquipmentCode (client/site tag), EquipmentName (EquipmentUseEnglish), IsInstallation (Boolean), Status (Active, Decommissioned, Under Repair), Manufacturer, Model, SerialNumber, InstallationDate, WarrantyExpiryDate, Criticality, and TechnicalSpecifications (custom key-value pairs).
- Associations: Linked to Room (with automatic inheritance of Floor and Building), primary Trade (e.g., 02-Electrical, HVAC, Plumbing), ParentEquipment (for sub-assemblies), and BIM_GlobalId.

### 3.2 QR Code Generation & Mobile Scanning
- Batch QR Label Printing: Generate printable PDF sheets of QR codes containing the EquipmentCode and human-readable label.
- Mobile QR Scanner (ScanEquipmentQR): Technicians scan an equipment QR code using the mobile camera:
  - Immediately opens the Equipment Inspection View (offline-capable).
  - Shows equipment specs, location (bl_id / LevelName / RoomCode), open Work Requests for that asset, and historical completed WRs.
  - Provides one-tap actions: Start Assigned PM, Create Fast Job (FJ), Create Long Job (LJ), or Log Technical Audit / QA Inspection.

## 4. Work Request (WR) Engine: PMs, Long Jobs (LJ), and Fast Jobs (FJ)
### 4.1 Shared Base Work Request (BaseWorkRequest) Architecture
All work order types share a common base structure with unified tracking:
- Identifiers: WR_ID (formatted auto-sequence, e.g., 2026000001), JobID, TicketSequence.
- Core Fields: WR_Type (PM, LJ, FJ), ESAWorkType (e.g., Preventive Maintenance, Corrective Maintenance), Description, ProblemLocation, Trade (TradeName), ExpectedHours, TotalTimeMinutes.
- Key Dates: CreatedDate, StartDate (Date To Perform), StartDateTBD (Boolean), DueDate, and MarginDate (latest permissible tolerance date before SLA breach).
- Percentage-Driven Status Engine (WR_Statuses): Central configurable status table mapping WorkRequestStatus, WorkRequestSubstatus, Percentage (e.g., 50% = Issued, 78% = Technically Completed, 100% = Closed/Approved), and ESAWorkType.

### 4.2 Preventive Maintenance (SmartPM) & Schedules (PMS)
- Checklist Standards (Blueprints): Reusable maintenance templates (ChecklistCode, Title, MaintenanceReason, Trade, ExpectedHours) containing ordered step definitions (PM_ScheduleStep).
- PM Schedules (PM_Schedule): Links a Blueprint to specific Equipment (or bulk locations) with frequency rules (Daily, Weekly, Monthly, Quarterly, Yearly, or Meter-based), lead-time days, and margin window.
- Schedule Operations:
  - Bulk Create PMS & Bulk Assign: Assign a blueprint to multiple Equipment items or Locations simultaneously.
  - Generate WRs (Single, Selected, or Next 30 Days Horizon): Automated engine that checks for existing cycle WRs (preventing duplicates), resolves location hierarchy (Equipment -> Room -> Floor -> Building), assigns the 50% Issued status, and instantiates all PM_WorkRequestStep and PM_StepOption records.
  - Overrule Issued WRs & Switch Blueprint: Admin actions to cancel/supersede open issued PM WRs or migrate a schedule to an updated checklist blueprint.

### 4.3 Long Jobs (LJ - Complex Corrective & Minor Projects)
- Designed for multi-day repairs, refurbishments, and engineering modifications:
  - Lifecycle Options: Request Creation -> Technical Assessment & Cost/Hours Estimation -> Quote/Budget Approval -> Parts Ordering & Hold/Freeze Management (ActiveFreezeName, PlannedFreezeText when waiting for spare parts or shutdown windows) -> Multi-Craft Execution -> Technical Completion (78%) -> Manager Sign-Off (100%).
  - Sub-Tasks & Labor/Parts Tracking: Log multiple craftspeople hours, spare parts consumed, external contractor invoices, and KPI delay reasons.

### 4.4 Fast Jobs (FJ - Rapid Reactive Maintenance)
- Streamlined 30-second workflow for technicians or helpdesk operators to log and close minor on-the-spot repairs (e.g., replacing a lamp, resetting a breaker, fixing a door closer):
  - Scan QR or pick Room -> Enter brief description & photo -> Log time spent -> Mark Technically Completed in a single screen.

## 5. Checklists, Work Sessions & QA Technical Audits
### 5.1 Dynamic SmartPM Checklists (PM_WorkRequestStep)
- Step Input Types: Boolean (Pass / Fail), Numeric Measurement (with MinThreshold, MaxThreshold, and Unit—auto-flags out-of-range values), Single/Multi-Select Options (PM_StepOption), and Free-Text Observation.
- Conditional Follow-Up & Evidence: If a step fails or exceeds thresholds, require a mandatory photo (PM_StepPhoto), technician comment, and optionally trigger a follow-up corrective WR (PM Follow-up tab).
- Step Audit Log (PM_StepAuditLog): Immutable timestamped record of who completed or modified each step and when.

### 5.2 Work Sessions & Time Tracking (WorkSession)
- Built-in start/pause/stop timer on mobile WRs calculating actual TotalTimeMinutes, with support for manual override accompanied by a mandatory TimerOverrideReason.

### 5.3 Technical Audit & QA Inspection (TechnicalAudit)
- Dedicated workflow for supervisors/QA inspectors to sample completed WRs or inspect equipment directly:
  - Populates QA_InspectedBy, QA_IssueDescription, QA_CorrectionComment, pass/fail score, and photo evidence, with ability to reopen a WR if quality standards are not met.

## 6. Craftsperson Assignment & Interactive Resource Calendar
- Craftsperson Profiles (EmployeeManagement): Links user accounts to Craftperson and EmployeeProfile records with assigned Trades, skill levels, shift schedules, and hourly rates.
- Assignment Modes:
  - Direct & Multi-Craft Assignment: Assign one or multiple craftspeople to a WR (BaseWorkRequest_Craftperson).
  - Unassigned Trade Pool (Unassigned WRs): WRs assigned to a Trade (e.g., 02-Electrical) without a specific person appear in the mobile Unassigned WRs tab so qualified technicians can self-assign/claim them in the field.
- Interactive Dispatch Calendar / Scheduler:
  - Drag-and-drop timeline (Day / Week / Month views) grouped by Craftsperson and Trade.
  - Visual capacity bars showing allocated ExpectedHours vs. daily available shift hours.
  - Color-coded WR blocks by type (PM, LJ, FJ), urgency, and status (Issued, In Progress, Frozen, Completed).

## 7. Offline-First Mobile App (UI_NativeMobile Equivalent)
- True Offline Operation: Full read/write capability in areas with zero cellular or Wi-Fi coverage:
  - Local persistence of assigned WRs, unassigned trade WRs, full Equipment & Location hierarchy (Building, Floor, Room), Checklist Steps, and offline photo queue.
  - Automatic background synchronization with conflict resolution plus a manual Sync trigger with sync status indicator.
- Technician Home & Advanced Filtering:
  - Toggle between My WRs and Unassigned WRs.
  - Collapsible Filter Panel: Filter simultaneously by Building, Floor, Room (via pop-up search pickers), WR_ID, Trade, Show only with checklist toggle, Due Date From/To, Margin Date From/To, and Multi-Select Equipment.
  - Multi-Select Equipment Picker: Searchable/filterable equipment list where tapping an item toggles Select (blue) <-> Unselect (orange/green) instantaneously in-place without losing scroll position or hiding rows, plus an Unselect All button and Reset Filter action that clears all criteria globally.
  - Clean WR Preview Cards: Compact card layout displaying WR_ID, [SmartPM - Code] | Reason, Margin and Due dates aligned on the same row, Trade and Type on the same row, and current Status badge.

## 8. Desk Reservations & Space Booking (DeskReservations)
- Interactive Floor Plan Booking: Employees view office floor plans (parsed from DWG), see real-time desk/meeting room availability (Green = Free, Red = Occupied, Gray = Assigned/Permanent), and book desks for specific dates or time slots.
- Check-In via QR Code: Each desk has a QR code; scanning it via the mobile app checks the user in, while unclaimed bookings auto-release after a configurable grace period.

## 9. Data Import/Export, File Storage & Power BI-Style Analytics
### 9.1 Bulk Database Import / Export Engine
- Excel (.xlsx) & CSV Import/Export: Dedicated admin interface with downloadable templates for bulk importing and exporting Locations (Building, Floor, Room), Equipment, PM_ChecklistStandards (with steps), PM_Schedules, Trades, Employees, and historical WorkRequests.
- Dry-Run Validation: Preview import diffs (new records vs. updated records by unique code) and highlight row/column validation errors before committing to the database.

### 9.2 Document & Media Storage
- Attach multiple files (PDF manuals, electrical diagrams, safety procedures, spreadsheets) to Equipment, Blueprints, and Work Requests (Attached Documents tab).
- Automatic client-side image compression on mobile before uploading checklist failure photos or audit images to Cloud Storage.

### 9.3 Automated Reporting & Built-In BI Analytics (Power BI Equivalent)
- Executive & Operational Dashboards:
  - PM Compliance & SLA Tracker: % of PMs completed before DueDate vs. within MarginDate vs. overdue.
  - Backlog & Workload Analysis: Open WRs by Trade, Building, and Status (50% Issued, Frozen, 78% Technically Completed).
  - Asset Reliability: Top problematic Equipment by corrective WR count (FJ + LJ), total downtime, and labor hours consumed.
  - Technician Productivity: Planned ExpectedHours vs. actual logged WorkSession hours per craftsperson.
- Automated Scheduled Exports: Scheduled Cloud Function that generates weekly/monthly PDF executive summaries and .xlsx KPI datasets emailed automatically to stakeholders, plus live BigQuery/OData feed for direct Microsoft Power BI / Looker Studio connection.

## 10. Security & Role-Based Access Control (RBAC)
- Administrator Matrix: UI-based role and permission manager allowing the Site Administrator to restrict page, module, field-level, and button access by user role:
  - SiteAdministrator: Full system configuration, DB import/export, role assignment, status/trade setup.
  - ESA_LongJobManager / PM_Planner: Create/edit schedules, generate bulk WRs, assign craftspeople on the calendar, manage freezes, approve 78% -> 100% closures, view BI dashboards.
  - QA_Inspector: Access to Technical Audit module, QA sign-off fields, and read access to all WRs/Equipment.
  - MobileTechnician / Craftperson: Offline mobile access, self-assign from Unassigned trade pool, execute checklists, log time/photos, create Fast Jobs.
  - StandardEmployee: Desk reservation booking and submitting basic facility helpdesk tickets.
'@ | Set-Content -Path "docs/MASTER_SPEC.md" -Encoding UTF8
## 11. Long Job (LJ) Complete State Machine (0% to 100% Archived), 750 EUR Escalation & Multi-Site Isolation

### 11.1 Work Request Cost Thresholds & PM -> FJ -> LJ Escalation Chain
- **PM (Preventive Maintenance)**: Planned scheduled maintenance. If an issue is found during a PM step, a follow-up **FJ** can be opened (`ParentPM_WR_ID`).
- **FJ (Fast Job)**: Unplanned reactive repair **under 750 EUR** (`EstimatedCostEur < 750`). Can be created standalone (e.g., broken door) or from a PM. If an FJ cannot resolve the issue or costs >= 750 EUR, escalating it opens a linked **LJ** starting at **Substatus `10%`** (`Work Request from Fast Job - On Hold for Decision, Budget, etc.`, linked via `OriginatingFJ_WR_ID` and `OriginatingPM_WR_ID`).
- **LJ (Long Job)**: Unplanned complex repair, refurbishment, or project **normally >= 750 EUR** (`EstimatedCostEur >= 750`). Can be created standalone at `0% RFQ` or `0% RFW` (e.g., diesel generator crash) or escalated from an FJ at `10%`.
- **"Print Yellow Page"** action is available in ALL LJ substatuses (`0%` through `100%`).

### 11.2 The 10 Official Long Job Roles
- **Full Process Roles**:
  1. `ESA_TO` (ESA Technical Officer)
  2. `ESA_TM` (ESA Trade Manager)
  3. `ESA_LJM` (ESA Long Job Manager)
  4. `ESA_CCM` (ESA Contract / Cost Control Manager)
  5. `ESA_DO` (ESA Drawing Office / Draftsman — approves Drawing/Engineering updates)
  6. `ESA_IM` (ESA CIFM Inventory Manager / Admin — approves CIFM Inventory updates)
  7. `TRADE_CM` (Contractor / Trade Contract Manager)
  8. `TRADE_TM` (Contractor / Trade Manager)
- **Simplified Process Roles**:
  9. `ESA_LONG_JOB`
  10. `TRADE_LONG_JOB`

### 11.3 Complete LJ Substatus & Role Permission Matrix (RFQ & RFW)
- **RFQ Track (Request for Quotation)**:
  - `0%` (Requested - New Request for Quotation): `Save -> 0%`, `Submit to Trade -> 20%`, `Submit for Acceptance -> 25%`, `Cancel -> 27%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`.
  - `10%` (Requested - Work Request from Fast Job - On Hold for Decision, Budget, etc.): `Save -> 10%`, `Submit to Trade -> 20%`, `Submit for Acceptance -> 25%`, `Cancel -> 27%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`.
  - `20%` (Requested - Quotation Preparation Offer by Contractor): `Save -> 20%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`), `In Progress (21%) -> 21%` (`TRADE_TM`, `TRADE_LONG_JOB`), `Submit for Acceptance -> 25%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`), `Cancel -> 27%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`).
  - `21%` (Requested - Quotation Preparation Offer by Trade): `Save -> 21%`, `Submit for Acceptance -> 25%` (`TRADE_TM`, `TRADE_LONG_JOB`), `Cancel -> 27%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`).
  - `23%` (Requested - Quotation Not Accepted by ESA-TM. Review by Contractor): `Save -> 23%`, `In Progress (21%) -> 21%` (`TRADE_TM`, `TRADE_LONG_JOB`), `Submit for Acceptance -> 25%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`), `Cancel -> 27%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`).
  - `25%` (Requested - Quotation Pending Acceptance by ESA-Trade Manager): `Save -> 25%`, `Send to User for Acceptance -> 26%`, `Accept -> 28%`, `Accept and Convert to RFW -> 30%`, `Request Review -> 23%`, `Reject -> 29%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`.
  - `26%` (Requested - Quotation Pending Approval for User Budget): `Save -> 26%`, `Accept -> 28%`, `Request Review -> 23%`, `Reject -> 29%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`.
  - `28%` (Requested - Quotation Accepted): `Save -> 28%`, `Convert RFQ to RFW -> 30%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`.
  - `27%` (Cancelled -> Archive -> Closed) & `29%` (Rejected -> Archive -> Closed).
- **RFW Track (Request for Work)**:
  - `0%` (Requested - New Request for Work) & `10%` (Work Request from Fast Job): `Save -> 0%/10%`, `Submit for Approval -> 30%`, `Cancel -> 27%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`.
  - `30%` (Requested - Pending Approval From ESA Technical Officer) & `31%` (Approved Waiting for Budget): `Save -> 30%/31%`, `Reject -> 29%`, `Request Review -> 23%`, `On Hold for Budget -> 31%`, `Approve & Order -> 32%` | Allowed: `ESA_TO` ONLY.
  - `32%` (Issued and In Process - Work Request Ordered to Contractor): `Save -> 32%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`), `Commit -> 40%` (`TRADE_TM`, `TRADE_LONG_JOB`).
  - `40%` (Commitment to Due Date & Price Details), `50%` (Work Request Execution), `55%` (On Hold for Access / Labor / Parts):
    * `Save -> 40% / 50% / 55%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`).
    * `Technically Completed -> 78% (if any Acceptance Gate is required) OR 94% (if no Acceptance Gates are required)` | Allowed: `TRADE_TM`, `TRADE_LONG_JOB` (and `ESA_IM` at 50%).

### 11.4 The 78% - 94% Dynamic Acceptance Engine (Pre-SAT, SAT, Drawing/Engineering, CIFM Inventory)
Each LJ has 3 configurable boolean flags set during project planning/execution: `RequiresSAT`, `RequiresDrawingUpdate`, `RequiresInventoryUpdate`.
- If all 3 flags are `false`: `Technically Completed` jumps directly from `40%/50%/55%` to `94%` (`All Acceptances Completed`).
- If any flag is `true`: `Technically Completed` transitions to `78%` (`Work Ready for Approvals Cycle`).
- **Gate Roles & Sub-Actions**:
  1. **Pre-SAT** (active when `RequiresSAT = true`): `TRADE_TM` / `TRADE_LONG_JOB` clicks `Approve Pre-SAT` at `78%` -> transitions to `79%` (`Pre-SAT Performed`).
  2. **SAT Acceptance** (`RequiresSAT = true`): At `79%`, `ESA_TO` / `ESA_TM` / `ESA_LONG_JOB` can click `Request Review` (stays `79%`), then `TRADE_TM` / `TRADE_LONG_JOB` clicks `Send Invitation` -> transitions to `80%` (`Work Request Ready for SAT Approval (Invite)`). When `ESA_TO` / `ESA_TM` / `ESA_LONG_JOB` clicks `Approve SAT` (at `79%` or `80%`), it transitions to `81%` (`SAT Approved`) if Drawing or CIFM Inventory is still pending, OR directly to `94%` if all other required gates are already approved.
  3. **Drawing / Engineering Gate** (`RequiresDrawingUpdate = true`): Approved by Draftsman `ESA_DO` (or `ESA_TO` / `ESA_TM` / `ESA_LONG_JOB`). Supports `Request Review` (ESA) and `Send Invitation` (`TRADE_TM`).
  4. **CIFM Inventory Gate** (`RequiresInventoryUpdate = true`): Approved by Inventory Admin `ESA_IM` (or `ESA_TO` / `ESA_TM` / `ESA_LONG_JOB`). Supports `Request Review` (ESA) and `Send Invitation` (`TRADE_TM`).
  - Whenever the LAST remaining required gate (`SAT`, `Drawing/Engineering`, or `CIFM Inventory`) is approved, the LJ substatus automatically becomes `94%` (`All Acceptances Completed`).

### 11.5 Post-Acceptance Financial & Closure Chain (94% to 100% Archived)
- `94%` (`All Acceptances Completed`): `Completed -> 95%` | Allowed: `TRADE_TM`, `TRADE_LONG_JOB`.
- `95%` (`Complete WR --> Cost Information + Customer Feedback`): `Sign Yellow Page -> 96%` | Allowed: `TRADE_CM`.
- `96%` (`Work Request Approved by Contractor Contract Manager`): `Approve Costs -> 97%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`.
- `97%` (`Consistency Check Approved by ESA Trade Manager`): `Final Approval -> 98%` | Allowed: `ESA_TO`.
- `98%` (`Work Request Approved by ESA Technical Officer`): `Confirm Invoice Information -> 99%` | Allowed: `ESA_TO`, `ESA_CCM`.
- `99%` (`Work Request Invoicing Completed`): `Confirm Payment -> 100%` | Allowed: `TRADE_CM`, `TRADE_TM`, `TRADE_LONG_JOB`.
- `100%` (`Payment Received, Work Request Completed`): `manual archiving -> 100% archived` (`Closed`).

### 11.6 Multi-Site Data Isolation (Site 01, Site 02, Site 03) & Access Governance Monitor
- Every Location (`Building`, `Floor`, `Room`), `Equipment`, `BaseWorkRequest`, `PM_Schedule`, and `Desk` belongs to a `SiteId` (e.g., `SITE-01`, `SITE-02`, `SITE-03`).
- Users assigned to `SITE-02` must NEVER see WRs, Locations, Equipment, or Schedules from `SITE-01` or `SITE-03`. Only global `SiteAdministrator` or users explicitly granted multi-site access can switch across sites.
- The RBAC & User Access Monitor (`/admin/rbac`) must provide a complete governance dashboard to inspect and configure: (a) User -> Assigned Site(s), System Role, LJ Role (`ESA_TO`, `ESA_DO`, `ESA_IM`, `TRADE_TM`, etc.), and Trades, (b) Site Isolation Matrix, and (c) Interactive LJ Substatus Role Permission Matrix (`0%` to `100%`).

## 11. Long Job (LJ) Complete State Machine (0% to 100% Archived), 750 EUR Escalation & Multi-Site Isolation

### 11.1 Work Request Cost Thresholds & PM -> FJ -> LJ Escalation Chain
- **PM (Preventive Maintenance)**: Planned scheduled maintenance. If an issue is found during a PM step, a follow-up **FJ** can be opened (`ParentPM_WR_ID`).
- **FJ (Fast Job)**: Unplanned reactive repair **under 750 EUR** (`EstimatedCostEur < 750`). Can be created standalone (e.g., broken door) or from a PM. If an FJ cannot resolve the issue or costs >= 750 EUR, escalating it opens a linked **LJ** starting at **Substatus `10%`** (`Work Request from Fast Job - On Hold for Decision, Budget, etc.`, linked via `OriginatingFJ_WR_ID` and `OriginatingPM_WR_ID`).
- **LJ (Long Job)**: Unplanned complex repair, refurbishment, or project **normally >= 750 EUR** (`EstimatedCostEur >= 750`). Can be created standalone at `0% RFQ` or `0% RFW` (e.g., diesel generator crash) or escalated from an FJ at `10%`.
- **"Print Yellow Page"** action is available in ALL LJ substatuses (`0%` through `100%`).

### 11.2 The 10 Official Long Job Roles
- **Full Process Roles**:
  1. `ESA_TO` (ESA Technical Officer)
  2. `ESA_TM` (ESA Trade Manager)
  3. `ESA_LJM` (ESA Long Job Manager)
  4. `ESA_CCM` (ESA Contract / Cost Control Manager)
  5. `ESA_DO` (ESA Drawing Office / Draftsman — approves Drawing/Engineering updates)
  6. `ESA_IM` (ESA CIFM Inventory Manager / Admin — approves CIFM Inventory updates)
  7. `TRADE_CM` (Contractor / Trade Contract Manager)
  8. `TRADE_TM` (Contractor / Trade Manager)
- **Simplified Process Roles**:
  9. `ESA_LONG_JOB`
  10. `TRADE_LONG_JOB`

### 11.3 Complete LJ Substatus & Role Permission Matrix (RFQ & RFW)
- **RFQ Track (Request for Quotation)**:
  - `0%` (Requested - New Request for Quotation): `Save -> 0%`, `Submit to Trade -> 20%`, `Submit for Acceptance -> 25%`, `Cancel -> 27%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`.
  - `10%` (Requested - Work Request from Fast Job - On Hold for Decision, Budget, etc.): `Save -> 10%`, `Submit to Trade -> 20%`, `Submit for Acceptance -> 25%`, `Cancel -> 27%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`.
  - `20%` (Requested - Quotation Preparation Offer by Contractor): `Save -> 20%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`), `In Progress (21%) -> 21%` (`TRADE_TM`, `TRADE_LONG_JOB`), `Submit for Acceptance -> 25%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`), `Cancel -> 27%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`).
  - `21%` (Requested - Quotation Preparation Offer by Trade): `Save -> 21%`, `Submit for Acceptance -> 25%` (`TRADE_TM`, `TRADE_LONG_JOB`), `Cancel -> 27%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`).
  - `23%` (Requested - Quotation Not Accepted by ESA-TM. Review by Contractor): `Save -> 23%`, `In Progress (21%) -> 21%` (`TRADE_TM`, `TRADE_LONG_JOB`), `Submit for Acceptance -> 25%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`), `Cancel -> 27%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`).
  - `25%` (Requested - Quotation Pending Acceptance by ESA-Trade Manager): `Save -> 25%`, `Send to User for Acceptance -> 26%`, `Accept -> 28%`, `Accept and Convert to RFW -> 30%`, `Request Review -> 23%`, `Reject -> 29%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`.
  - `26%` (Requested - Quotation Pending Approval for User Budget): `Save -> 26%`, `Accept -> 28%`, `Request Review -> 23%`, `Reject -> 29%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`.
  - `28%` (Requested - Quotation Accepted): `Save -> 28%`, `Convert RFQ to RFW -> 30%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`.
  - `27%` (Cancelled -> Archive -> Closed) & `29%` (Rejected -> Archive -> Closed).
- **RFW Track (Request for Work)**:
  - `0%` (Requested - New Request for Work) & `10%` (Work Request from Fast Job): `Save -> 0%/10%`, `Submit for Approval -> 30%`, `Cancel -> 27%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`.
  - `30%` (Requested - Pending Approval From ESA Technical Officer) & `31%` (Approved Waiting for Budget): `Save -> 30%/31%`, `Reject -> 29%`, `Request Review -> 23%`, `On Hold for Budget -> 31%`, `Approve & Order -> 32%` | Allowed: `ESA_TO` ONLY.
  - `32%` (Issued and In Process - Work Request Ordered to Contractor): `Save -> 32%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`), `Commit -> 40%` (`TRADE_TM`, `TRADE_LONG_JOB`).
  - `40%` (Commitment to Due Date & Price Details), `50%` (Work Request Execution), `55%` (On Hold for Access / Labor / Parts):
    * `Save -> 40% / 50% / 55%` (`ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`).
    * `Technically Completed -> 78% (if any Acceptance Gate is required) OR 94% (if no Acceptance Gates are required)` | Allowed: `TRADE_TM`, `TRADE_LONG_JOB` (and `ESA_IM` at 50%).

### 11.4 The 78% - 94% Dynamic Acceptance Engine (Pre-SAT, SAT, Drawing/Engineering, CIFM Inventory)
Each LJ has 3 configurable boolean flags set during project planning/execution: `RequiresSAT`, `RequiresDrawingUpdate`, `RequiresInventoryUpdate`.
- If all 3 flags are `false`: `Technically Completed` jumps directly from `40%/50%/55%` to `94%` (`All Acceptances Completed`).
- If any flag is `true`: `Technically Completed` transitions to `78%` (`Work Ready for Approvals Cycle`).
- **Gate Roles & Sub-Actions**:
  1. **Pre-SAT** (active when `RequiresSAT = true`): `TRADE_TM` / `TRADE_LONG_JOB` clicks `Approve Pre-SAT` at `78%` -> transitions to `79%` (`Pre-SAT Performed`).
  2. **SAT Acceptance** (`RequiresSAT = true`): At `79%`, `ESA_TO` / `ESA_TM` / `ESA_LONG_JOB` can click `Request Review` (stays `79%`), then `TRADE_TM` / `TRADE_LONG_JOB` clicks `Send Invitation` -> transitions to `80%` (`Work Request Ready for SAT Approval (Invite)`). When `ESA_TO` / `ESA_TM` / `ESA_LONG_JOB` clicks `Approve SAT` (at `79%` or `80%`), it transitions to `81%` (`SAT Approved`) if Drawing or CIFM Inventory is still pending, OR directly to `94%` if all other required gates are already approved.
  3. **Drawing / Engineering Gate** (`RequiresDrawingUpdate = true`): Approved by Draftsman `ESA_DO` (or `ESA_TO` / `ESA_TM` / `ESA_LONG_JOB`). Supports `Request Review` (ESA) and `Send Invitation` (`TRADE_TM`).
  4. **CIFM Inventory Gate** (`RequiresInventoryUpdate = true`): Approved by Inventory Admin `ESA_IM` (or `ESA_TO` / `ESA_TM` / `ESA_LONG_JOB`). Supports `Request Review` (ESA) and `Send Invitation` (`TRADE_TM`).
  - Whenever the LAST remaining required gate (`SAT`, `Drawing/Engineering`, or `CIFM Inventory`) is approved, the LJ substatus automatically becomes `94%` (`All Acceptances Completed`).

### 11.5 Post-Acceptance Financial & Closure Chain (94% to 100% Archived)
- `94%` (`All Acceptances Completed`): `Completed -> 95%` | Allowed: `TRADE_TM`, `TRADE_LONG_JOB`.
- `95%` (`Complete WR --> Cost Information + Customer Feedback`): `Sign Yellow Page -> 96%` | Allowed: `TRADE_CM`.
- `96%` (`Work Request Approved by Contractor Contract Manager`): `Approve Costs -> 97%` | Allowed: `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`.
- `97%` (`Consistency Check Approved by ESA Trade Manager`): `Final Approval -> 98%` | Allowed: `ESA_TO`.
- `98%` (`Work Request Approved by ESA Technical Officer`): `Confirm Invoice Information -> 99%` | Allowed: `ESA_TO`, `ESA_CCM`.
- `99%` (`Work Request Invoicing Completed`): `Confirm Payment -> 100%` | Allowed: `TRADE_CM`, `TRADE_TM`, `TRADE_LONG_JOB`.
- `100%` (`Payment Received, Work Request Completed`): `manual archiving -> 100% archived` (`Closed`).

### 11.6 Multi-Site Data Isolation (Site 01, Site 02, Site 03) & Access Governance Monitor
- Every Location (`Building`, `Floor`, `Room`), `Equipment`, `BaseWorkRequest`, `PM_Schedule`, and `Desk` belongs to a `SiteId` (e.g., `SITE-01`, `SITE-02`, `SITE-03`).
- Users assigned to `SITE-02` must NEVER see WRs, Locations, Equipment, or Schedules from `SITE-01` or `SITE-03`. Only global `SiteAdministrator` or users explicitly granted multi-site access can switch across sites.
- The RBAC & User Access Monitor (`/admin/rbac`) must provide a complete governance dashboard to inspect and configure: (a) User -> Assigned Site(s), System Role, LJ Role (`ESA_TO`, `ESA_DO`, `ESA_IM`, `TRADE_TM`, etc.), and Trades, (b) Site Isolation Matrix, and (c) Interactive LJ Substatus Role Permission Matrix (`0%` to `100%`).

## 12. Operational Refinements: Separated PM/FJ/LJ Views, 3-Tier Equipment Tree, Favourable Checklist Logic & Trade-Role Auto-Resolution

### 12.1 Global Persistent State & Unlocked Site Switcher
- All Web Portal entities (Sites, Buildings, Floors, Rooms, Equipment, Checklist Blueprints, PM Schedules, Work Requests [PM, FJ, LJ], Users, and Trade-Role Mappings) MUST be stored in a unified client-side store backed by `localStorage` (with a "Reset Demo Data" button) so creating or editing any record persists across page navigation and browser reloads.
- The top-bar **Site Dropdown** (`SITE-01 ESOC Darmstadt`, `SITE-02 ESTEC Noordwijk`, `SITE-03 ESRIN Frascati`) must ALWAYS be enabled and interactive so the tester can switch sites freely and see strict site filtering in real time.

### 12.2 Classical Trades & Trade-to-Role Governance Matrix
- The 7 standard Classical Trades across the entire platform are:
  1. `Mechanical`
  2. `Civil`
  3. `Electrical`
  4. `MultiTechnic`
  5. `Cleaning`
  6. `HeavyGang`
  7. `Catering`
- In `/admin/rbac`, administrators must be able to configure and monitor **Role Assignments in Relation to Trades & Sites**, specifically mapping which personnel hold the following roles for each of the 7 Classical Trades:
  - `ESA_TM` (ESA Trade Manager)
  - `ESA_CCM` (ESA Cost Centre Manager)
  - `TRADE_TM` (Trade Manager)
  - `TRADE_CM` (Trade Contract Manager)
  - Plus cross-cutting/site roles: `ESA_TO` (Technical Officer), `ESA_LJM` (Long Job Manager), `ESA_DO` (Draftsman / Drawing Office), `ESA_IM` (CIFM Inventory Admin), `QA_Inspector`, and `MobileTechnician`.

### 12.3 Long Job (LJ) Creation Form Rules
When creating a new Long Job (`LJ`), the user must define:
1. **Trade**: Chosen from the 7 Classical Trades (`Mechanical`, `Civil`, `Electrical`, `MultiTechnic`, `Cleaning`, `HeavyGang`, `Catering`).
2. **Equipment (Optional)**:
   - If an Equipment item is selected, its **Location (`RoomCode` / `LevelName` / `bl_id`) is automatically retrieved and populated** from the Equipment record.
   - If no Equipment is selected (e.g., painting a room or replacing floor tiles on a whole floor of Building P), the user can manually select **Building only**, **Building + Floor**, or **Building + Floor + Room**.
3. **Trade-Linked Roles (Auto-Retrieved from Trade)**:
   - Selecting the **Trade** automatically retrieves and populates the default assigned personnel for that Trade (with dropdowns allowing manual override if multiple users hold that role for the trade):
     * **ESA Trade Manager (`ESA_TM`)**
     * **ESA Cost Centre Manager (`ESA_CCM`)**
     * **Trade Manager (`TRADE_TM`)**
     * **Trade Contract Manager (`TRADE_CM`)**

### 12.4 Separated Work Request Views (PM, FJ, LJ) & PM Status Buckets
Work Requests must NOT be mixed in a single undifferentiated table. Provide 3 clearly separated workspaces/tabs (and sidebar links):
1. **Preventive Maintenance (`PM`) View**:
   Organized into 4 explicit status sub-tabs/buckets:
   - **Issued (`50%`) + On Hold for Labour/Parts/Access (`55%`)**
   - **Technically Completed (`78%`)**
   - **Cancelled (`27%`)**
   - **Completed (`100%`)**
2. **Fast Jobs (`FJ`) View**: Dedicated reactive maintenance (< 750 EUR) workspace with one-click escalation to `LJ` (at `10%`).
3. **Long Jobs (`LJ`) View**: Dedicated complex maintenance/project (>= 750 EUR) workspace with full `0% -> 100%` RFQ/RFW workflow and `78%–94%` acceptance gates.

### 12.5 Checklist Blueprints (Favourable Answer Definition & Select Options) & PM Schedules CRUD
- **Checklist Blueprints**:
  - Creating or editing a Blueprint must persist in the global store.
  - When a step's `InputType` is `SingleSelect` or `MultiSelect`, the UI must provide an interactive **Options List Builder** to add/edit/remove options (`Label`, `Value`, and `IsFavourable: boolean`).
  - **Favourable vs. Unfavourable Step Logic**: Every checklist step must define what answer is **Favourable (Pass)**.
    * For `Boolean` steps (`Yes` / `No`): Default Favourable answer is `"Yes"` (`FavourableBoolean: true`), but the creator can set `"No"` as Favourable (`FavourableBoolean: false`, e.g., "Any abnormal vibration or leak?"). During execution, if the technician selects the **unfavourable** answer, the step is flagged as Failed and requires a mandatory photo + comment (and enables opening a follow-up FJ).
    * For `SingleSelect` / `MultiSelect`: Selecting any option marked `IsFavourable: false` flags the step as Unfavourable/Failed.
    * For `Numeric`: Values within `[MinThreshold, MaxThreshold]` are Favourable; out-of-range values are Unfavourable/Failed.
- **PM Schedules**:
  - Users must be able to **Add New PM Schedule** and **Edit Existing PM Schedule** via a full modal (selecting Blueprint, Equipment/Location, Trade, Frequency, Next Due Date, Lead-Time Days, Margin Days, Active status) and save persistently.

### 12.6 Three-Level Equipment Hierarchy ("Subcomponent of")
- Equipment records must support at least 3 explicit hierarchy levels via `HierarchyLevel` (`'Installation' | 'Subequipment' | 'SubSubEquipment'`) and `ParentEquipmentCode` ("Subcomponent of"):
  1. **Level 1 — `Installation`** (root system, e.g., `EQ-001` Main HVAC Chiller Plant)
  2. **Level 2 — `Subequipment`** (subcomponent of an Installation, e.g., `EQ-001-A` Primary Chilled Water Pump)
  3. **Level 3 — `SubSubEquipment`** (subcomponent of a Subequipment, e.g., `EQ-001-A-1` Mechanical Shaft Seal / Differential Pressure Sensor)
- The `/equipment` registry must display a clear expandable 3-level tree / hierarchy badge and allow setting "Subcomponent of" (`ParentEquipmentCode`) when adding or editing equipment.

## 13. Pop-Up Location Pickers (Building <-> Floor <-> Room) & Multi-Select Equipment Modal Specification

### 13.1 Main Screen UI Pattern (No Native `<select>` Dropdowns)
Do NOT use native `<select>` dropdowns for Building, Floor, Room, or Equipment on Technician Home, Filter Panels, Select Equipment, or Work Request Creation/Edit screens. Render each selector as a horizontal picker row:
- **Building Row**: Read-only display box showing `{bl_id} - {buildingName}` or placeholder `All Buildings` | Right side: `Select...` button (opens Building Popup) + `✕` button (visible ONLY when a Building is selected).
- **Floor Row**: Read-only display box showing `{levelName}` or placeholder `All Floors` | Right side: `Select...` button (opens Floor Popup) + `✕` button (visible ONLY when a Floor is selected).
- **Room Row**: Read-only display box showing `{roomCode} - {roomName}` or placeholder `All Rooms` | Right side: `Select...` button (opens Room Popup) + `✕` button (visible ONLY when a Room is selected).
- **Equipment Row**: Read-only display box showing comma-separated selected `EquipmentCode`s (e.g., `0000000006, 0000000007`) or placeholder `All Equipment` | Right side: `Select...` button (opens Multi-Select Equipment Modal) + `✕` button (visible ONLY when >=1 Equipment is selected).

### 13.2 Bidirectional Cascading Logic (Top-Down & Bottom-Up)
1. **Bottom-Up Auto-Resolution (Child Automatically Fills Parents)**:
   - Picking a **Room** directly from the Room Pop-Up automatically resolves and populates its parent **Floor (`levelName`)** and grandparent **Building (`bl_id`)** into the Floor and Building fields.
   - Picking a **Floor** directly from the Floor Pop-Up automatically resolves and populates its parent **Building (`bl_id`)** into the Building field.
   - Picking an **Equipment** item (in single-equipment WR creation) automatically resolves and populates its `Room`, `Floor`, and `Building`.
2. **Top-Down Filtering (Parents Filter Child Pop-Ups)**:
   - **Floor Pop-Up**: If `selectedBuilding` is set, only display Floors where `floor.buildingId == selectedBuilding.id`. If empty, display all Floors across the active Site sorted by Building Code, then Floor Name.
   - **Room Pop-Up**: If `selectedFloor` is set, only display Rooms where `room.floorId == selectedFloor.id`. Else if `selectedBuilding` is set, display all Rooms where `room.buildingId == selectedBuilding.id`. Else display all Rooms across the active Site.
3. **Parent Change Conflict Check**:
   - If the user opens the Building Pop-Up and selects a different Building than the currently selected Floor/Room's parent, automatically clear `selectedFloor` and `selectedRoom`.
   - If the user changes Floor to a different Floor, automatically clear `selectedRoom` if it does not belong to the newly chosen Floor.
4. **Cascading Clear (`✕` Button) Rules**:
   - Clicking `✕` on **Building**: Clears `selectedBuilding`, `selectedFloor`, and `selectedRoom`.
   - Clicking `✕` on **Floor**: Clears `selectedFloor` and `selectedRoom`, keeping `selectedBuilding` intact.
   - Clicking `✕` on **Room**: Clears ONLY `selectedRoom`, keeping `selectedBuilding` and `selectedFloor` intact.

### 13.3 Pop-Up Picker Modal Design (`PickBuilding`, `PickFloor`, `PickRoom`)
- **Modal Header**: Title (`Select Building`, `Select Floor`, or `Select Room`) + Close (`✕`) button.
- **Instant Live Search Bar**:
  - In `Select Room`: searches by `roomCode`, `roomName`, `levelName`, or `bl_id`.
  - In `Select Floor`: searches by `levelName` or `bl_id`.
  - In `Select Building`: searches by `bl_id` or `buildingName`.
- **Scrollable Item List**:
  - **Room Row**: Primary text: `{roomCode} - {roomName}` | Subtitle: `Floor: {levelName} • Building: {bl_id} ({areaM2} m²)` | Right side: blue `Select` button.
  - **Floor Row**: Primary text: `{levelName}` | Subtitle: `Building: {bl_id}` | Right side: blue `Select` button.
  - **Building Row**: Primary text: `{bl_id} - {buildingName}` | Right side: blue `Select` button.
- **Selection Action**: Clicking `Select` updates state (running Bottom-Up Auto-Resolution and Parent Conflict Check), closes ONLY the active picker modal, and immediately updates the underlying screen.

### 13.4 Multi-Select Equipment Pop-Up (`Select Equipment`)
1. **Collapsible Location & Text Filter Header (`Filter ▼`)**:
   - Contains the exact same 3 horizontal pop-up picker rows (`Building`, `Floor`, `Room` with their `Select...` and `✕` buttons), pre-populated from the parent screen's active location state, plus live text search inputs for `Equipment Code` and `Equipment Name`.
   - Changing Building, Floor, or Room inside this header immediately filters the Equipment list below.
2. **Equipment List & In-Place Toggle (`Select` <-> `Unselect`)**:
   - Sorted strictly by `equipmentCode` ascending so rows never jump around.
   - Each card displays:
     * Line 1: `EQ: {equipmentCode}` (e.g., `EQ: 0000000006`)
     * Line 2: `{equipmentName}` (e.g., `VRF Indoor AC Unit - Open Office West`) + location subtitle
     * Line 3: Full-width **Blue `Select`** button (if not selected) OR full-width **Orange/Green `Unselect`** button (if selected).
   - **Strict In-Place Rule**: Clicking `Select` or `Unselect` toggles the button state in-place immediately without hiding the row or losing scroll position.
3. **Sticky Bottom Action Bar**:
   - **Confirm Selection (Primary Blue)**: Commits the staged equipment IDs into the main screen's Equipment display box (comma-separated `EquipmentCode`s) and closes the modal.
   - **Cancel (Secondary Gray/Blue)**: Closes the modal and discards any selection changes made during that modal session.
   - **Unselect All (Warning Orange)**: Clears all staged equipment IDs and flips all visible buttons back to `Select` in-place.
   - **Reset Filter (on Technician Home / Filter Panel)**: Clears `selectedBuilding`, `selectedFloor`, `selectedRoom`, all date/text filters, AND empties `selectedEquipmentIds[]`.

## 14. Checklist Favourable/Unfavourable Builder, Full Long Job Details & Action Bar, Team Leader 100% Overview & Unified WR Activity/Comment Timeline

### 14.1 Checklist Step Favourable/Unfavourable Logic & Options Builder (All Input Types Except FreeText)
Every checklist step (in Blueprint Builder, Checklist Executor, and Team Leader Overview) MUST explicitly define and visually badge **Favourable (Green/Pass)** vs. **Unfavourable (Red/Fail)** answers for all input types except `FreeText`:
1. **`Boolean` (Yes / No)**:
   - Author selects which answer is Favourable: **Default = `Yes` is Favourable** (`favourableBoolean: true`), or toggle to **`No` is Favourable** (`favourableBoolean: false`).
   - Display a clear visual preview in the builder: e.g., `Favourable: YES (Green) | Unfavourable: NO (Red - triggers failure rule)`.
2. **`SingleSelect` & `MultiSelect`**:
   - When `SingleSelect` or `MultiSelect` is chosen in the Blueprint Builder, render an interactive **Options Manager** inside the step card:
     * Button `+ Add Option` to add options (`optionId`, `label`, `isFavourable: boolean`).
     * Each option row has a text input for the label, a green/red toggle button **`Favourable (Pass)` ↔ `Unfavourable (Fail)`**, and a delete button.
     * Pre-populate 2 default options when switching a step to `SingleSelect` or `MultiSelect` so it is never empty by accident.
3. **`Numeric`**:
   - Render inputs for `Unit` (e.g., `bar`, `°C`, `V`), `MinThreshold` (Favourable minimum), and `MaxThreshold` (Favourable maximum). Values within `[MinThreshold, MaxThreshold]` are Favourable (Green); values outside are Unfavourable (Red).
4. **Craftsperson & Team Leader Visibility + Team Leader 100% Closure**:
   - Both the Craftsperson executing the checklist and the **Team Leader (`TeamLeader` role)** reviewing WRs must see each step's answer badged clearly as **GREEN `FAVOURABLE`** or **RED `UNFAVOURABLE`** (along with failure photos and comments).
   - Provide a **Team Leader Overview / Approval Queue** across PM and FJ views where the Team Leader reviews `78% Technically Completed` WRs, inspects all checklist steps (highlighting any Unfavourable answers), and clicks **`Approve & Push to 100% (Completed)`** (or **`Reopen to 50%`** if rework is needed).

### 14.2 Complete Long Job (LJ) Creation & Details Drawer (Never Hide Stage Buttons)
1. **Create Long Job Modal**:
   - **Process Track**: Select `RFQ (Request for Quotation)` or `RFW (Request for Work)`.
   - **Trade**: Select from the 7 Classical Trades (`Mechanical`, `Civil`, `Electrical`, `MultiTechnic`, `Cleaning`, `HeavyGang`, `Catering`).
   - **Equipment (Optional) & Auto-Location**: Picking an Equipment item automatically populates its `Building`, `Floor`, and `Room` fields. Clearing Equipment allows picking `Building`, `Building + Floor`, or `Building + Floor + Room` manually.
   - **Auto-Retrieved Trade Roles Card**: Selecting a `Trade` automatically looks up and displays the assigned personnel for that Trade (with dropdowns to override):
     * `ESA Trade Manager (ESA_TM)`
     * `ESA Cost Centre Manager (ESA_CCM)`
     * `Trade Manager (TRADE_TM)`
     * `Trade Contract Manager (TRADE_CM)`
     * Plus `ESA Technical Officer (ESA_TO)`, `Draftsman (ESA_DO)`, and `CIFM Inventory Admin (ESA_IM)`.
2. **Long Job Details Drawer**:
   - Must display ALL LJ information: Process (`RFQ`/`RFW`), Current Substatus (`0%`–`100%`) with visual progress bar, Trade, Location (`Building / Floor / Room`), Equipment, Estimated & Actual Cost (`EUR`), Key Dates (`Created`, `Start`, `Due`, `Margin`), Freeze status & controls, Escalation chain links (`ParentPM_WR_ID`, `OriginatingFJ_WR_ID`), Assigned Trade Roles (`ESA_TM`, `ESA_CCM`, `TRADE_TM`, `TRADE_CM`, `ESA_TO`, `ESA_DO`, `ESA_IM`), and Attached Files/Images (with upload & remove buttons).
   - **Stage Transition Action Buttons (Always Visible & Testable)**:
     * Render all valid next-stage transition buttons for the current substatus (`0%` through `100% archived`, e.g., `Submit to Trade -> 20%`, `In Progress -> 21%`, `Submit for Acceptance -> 25%`, `Accept & Convert to RFW -> 30%`, `Approve & Order -> 32%`, `Commit -> 40%`, `Start Execution -> 50%`, `Put On Hold -> 55%`, `Technically Completed -> 78% / 94%`, `78%–81% Acceptance Gate buttons`, `Completed -> 95%`, `Sign Yellow Page -> 96%`, `Approve Costs -> 97%`, `Final Approval -> 98%`, `Confirm Invoice -> 99%`, `Confirm Payment -> 100%`).
     * Each button shows the permitted LJ Role badge (e.g., `[ESA_TO]`, `[TRADE_TM]`, `[ESA_DO]`). If `SiteAdministrator` is active or if the user enables the inline **"Role Simulator / Act As"** selector inside the drawer, allow clicking ANY valid next-stage button immediately and log the exact actor & role in the Activity Timeline.

### 14.3 Unified Activity Log & Versioned Comment Section on EVERY WR (PM, FJ, LJ)
Every Work Request (`PM`, `FJ`, and `LJ`) must include a unified **Activity & Comments Timeline (`WRActivityTimeline`)** in its detail drawer:
1. **Three Filter Modes**:
   - `All (Comments & Logs)` — unified chronological stream of human comments and automatic system logs.
   - `Human Comments Only` — filters to only messages written by users.
   - `Automatic Logs Only` — filters to only system-generated audit events.
2. **Automatic System Event Logging (Who, When, What)**:
   Automatically append an immutable log entry whenever any action happens on the WR:
   - Status/Substatus transitions: e.g., `"WR was set to 78% (Technically Completed) by Thomas (MobileTechnician)"`, `"LJ was transformed from 10% to 20% (Submit to Trade) by Lidija (ESA_TM)"`, `"WR pushed from 78% to 100% (Completed) by Gregor (TeamLeader)"`.
   - Checklist actions: e.g., `"Marko finished checklist (5/5 steps completed — 4 Favourable, 1 Unfavourable)"` or `"Step 2 marked Unfavourable by Marko"`.
   - Acceptance Gates: e.g., `"Draftsman (ESA_DO) gave OK for Drawing/Engineering update"`, `"CIFM Inventory Admin (ESA_IM) gave OK for Inventory update"`.
   - Attachments: e.g., `"Image 'valve_leak.png' was added by Marko"`, `"File 'old_quote.pdf' was removed by Lidija"`.
3. **Editable Human Comments with Permanent Version History**:
   - Any user can post a comment (`authorName`, `authorRole`, `createdAt`, `text`).
   - A user can click **`Edit`** on their own comment to update the text.
   - Editing a comment NEVER deletes or hides the old text: the previous text and its timestamp are pushed into `editHistory[]`, and the comment card displays an `(Edited)` badge with a visible/expandable **"Previous Versions"** history showing every prior version of that comment to all users.

## 15. Mendix-Style Multi-Tab PM `WR Details Popup` & Manual 78% Completion Rule

### 15.1 Strict Rule: Finishing a Checklist NEVER Auto-Advances Status to 78%
- Completing all steps in a checklist must NEVER automatically change `WorkRequestStatus` or `SubstatusPercentage` to `78%`.
- When all checklist steps are answered, mark the checklist as completed and log `"Checklist finished by {User}"` in `Checklist history` and `History`, while keeping the WR at `50% (Issued)` (or `55% On Hold`) so the user can still log labor hours, upload documents, or create follow-up Fast Jobs.
- Moving a PM WR to `27% (Cancelled)`, `55% (On Hold for Access/Labor/Parts)`, `78% (Technically Completed)`, or `100% (Completed)` is ALWAYS an explicit manual action performed in the **`Labor, parts & Completion`** tab.

### 15.2 Wide Multi-Tab `WR Details Popup` Structure (Exact Mendix Layout)
Opening a PM Work Request opens a wide modal (`WR Details Popup`) with the following 8 top tabs and 2 persistent bottom collapsible sections:

1. **Tab 1: `Work request details`** (4 collapsible Group Boxes):
   - **Group Box 1 — `Work Request`**:
     * Left column: `WR ID`, `Work request status`, `Start date (Date To Perform)`, `Start date (TBD)`, `created date`.
     * Right column: `ESA Work Type`, `Work request substatus` (e.g., `50%`, `55%`, `78%`, `27%`, `100%`), `Due date`, `Margin date`, `Trade name`, `Expected hours`.
   - **Group Box 2 — `Work Location`**:
     * Left column: `Room code`, `Level name`, `bl id`.
     * Right column: `Problem location`.
   - **Group Box 3 — `Equipment` (Group box)**:
     * Left column: `Equipment code`, `Local equipment code`, `Equipment name`, `Equipment Standard Description`, `Equipment standard ID`.
     * Right column: `Is installation` (Yes / No dropdown).
   - **Group Box 4 — `Preventive Maintenance Procedure Details`**:
     * Left column: `PMP ID Original`, `PMP ID Smart`, `PM Procedure Description`, `PM Procedure Description SMART`, `Responsible company`, `Responsible person`.
     * Right column: `PMS ID Original`, `PMS ID Smart`.

2. **Tab 2: `Labor, parts & Completion`**:
   - **`Assign Craftperson`** button + `WR ID` header.
   - **Craftperson Labor Table** with filter row and columns: `Hourly rate`, `Working time` (hours/minutes), `Name`, `LastName` (with ability to assign craftspeople and log working time).
   - **`WR Statuses` Selector Dropdown**: Allows selecting `50% - Issued`, `55% - On Hold for Access`, `55% - On Hold for Labor`, `55% - On Hold for Parts`, `78% - Technically Completed`, `27% - Cancelled`, `100% - Completed`.
   - **3 Explicit Status Action Buttons**:
     * Red button: **`Cancel WR (27%)`**
     * Blue outlined button: **`Technically Completed (78%)`**
     * Blue outlined button: **`Complete (100%)`** (for Team Leader / Supervisor closure)
   - **`Message text` textarea + `Post` button**: Posts a human comment directly into the bottom `History` section.

3. **Tab 3: `KPI & Others`**:
   - SLA compliance status (Before Due Date / Within Margin Date / Overdue), On-Hold/Freeze details (`55%` reason), downtime tracking, and KPI notes.

4. **Tab 4: `Attached Documents`**:
   - **`+ New WR Document`** button + `Name` search filter input.
   - Document table showing attached files (e.g., `.xlsx`, `.pdf`, images) with **`Open`** and **`Delete`** buttons on every row. Adding or deleting a document automatically writes an entry to `History`.

5. **Tab 5: `Checklist`** & **Tab 8: `Checklist - Smart PM`**:
   - **`Checklist - Smart PM`** tab displays:
     * `Checklist Standard` dropdown/field showing the active blueprint.
     * **`Modify Checklist..`** button (opens the interactive step-by-step Checklist Executor modal to fill or update answers without auto-closing the WR to 78%).
     * Filterable Step Table with columns: `Sequence`, `Checklist step`, `Expected value Unit`, `Measured value`, `Is completed` (`Yes`/`No` filter), `Craftperson comment`, plus **Favourable (Green) / Unfavourable (Red)** status badge and failure photo preview.
   - **`Checklist`** tab displays legacy/standard checklist summary items or read-only print view.

6. **Tab 6: `PM Follow-up`**:
   - **`Create FastJob`** button (opens a modal pre-linked to this PM's Equipment and Location to create a reactive Fast Job `< 750 EUR`, which can later be escalated to a Long Job `>= 750 EUR`).
   - Filterable table of linked Follow-Up Fast Jobs with columns: `Urgency`, `Description`, `Reported date`, `Problem location`, `Job ID`, `Due date`, `Start date`, and current status (clicking a row opens that Fast Job).

7. **Tab 7: `AuditLog`**:
   - QA / Technical Audit inspection records (`To Be Inspected`, `Passed Inspected`, `PM WRs to be corrected`) and full system audit trail.

8. **Persistent Bottom Collapsible Sections (Visible across tabs at the bottom of `WR Details Popup`)**:
   - **`Checklist history`** (collapsible `+`/`-` bar): Filterable table with columns `Timestamp`, `Performed by`, `Action type`, `Step reference`, `Details`.
   - **`History`** (collapsible `+`/`-` bar): Unified stream of **Human Comments** (from `Message text -> Post`, editable with visible version history) and **Automatic System Logs** (who changed status, who finished checklist, who added/deleted documents, when), with filter toggles for `All`, `Human Comments Only`, and `Automatic Logs Only`.

## 16. Mendix Preventive Maintenance Operational Sub-Queues & Wide Multi-Tab `FJ` and `LJ` Details Popups

### 16.1 Complete Mendix Preventive Maintenance Sub-Navigation & Queues
Under Preventive Maintenance (`/preventive-maintenance` and `/smart-pm`), provide direct sub-navigation tabs/views matching the Mendix operational sidebar:
1. **`PMP` (Preventive Maintenance Procedures / Blueprints)**: Create and edit procedures/checklists with Favourable/Unfavourable rules for Boolean, Numeric, SingleSelect, and MultiSelect steps.
2. **`Assign PMP to EQ`**: Interactive bulk & single assignment matrix to link `PMP` blueprints directly to `Equipment` items (filtered via the Pop-Up Location Pickers `Building <-> Floor <-> Room` and 3-level Equipment hierarchy `Installation -> Subequipment -> SubSubEquipment`), automatically creating or updating `PM_Schedule` records.
3. **`Define PM Schedules`** & **`Generate Work Request`**: Full CRUD on PM schedules and horizon/selected WR generator.
4. **`Manage Craftperson`**: Dedicated view to manage Craftsperson profiles (`Name`, `LastName`, `Trade`, `Hourly rate`, `Working time / Shift hours`, `Assigned Site`, `Skill Level`) used across the `Assign Craftperson` tables.
5. **The 6 Operational PM Work Request Queues**:
   - **`Issued PM WRs`**: Active PMs at `50% (Issued)` and `55% (On Hold for Access / Labor / Parts)`.
   - **`To Be Inspected PM WRs`**: PMs at `78% (Technically Completed)` awaiting Team Leader / QA inspection (`QA_InspectionStatus == 'Pending'` or not yet inspected).
   - **`Passed Inspected PM WRs`**: PMs inspected by QA / Team Leader and marked as **Passed** (`QA_InspectionStatus == 'Passed'`), ready for or pushed to `100% Completed`.
   - **`PM WRs to be corrected`**: PMs that failed QA inspection or Team Leader review (`QA_InspectionStatus == 'ToBeCorrected'`), displaying the mandatory `QA_IssueDescription` and `QA_CorrectionComment` so technicians can fix the issue and re-submit.
   - **`Completed PM WRs`**: Closed PMs at `100% (Completed)`.
   - **`Canceled PM WRs`**: Canceled PMs at `27% (Cancelled)`.

### 16.2 Wide Multi-Tab `FJ Details Popup` (Fast Jobs < 750 EUR)
Replace the narrow side drawer for Fast Jobs with a wide Mendix-style `FJ Details Popup` modal containing:
- **Tab 1: `Work request details`**:
  * Group Box 1 (`Fast Job Details`): `WR ID`, `Job ID`, `Work request status`, `Work request substatus` (`50%`, `55%`, `78%`, `27%`, `100%`), `Urgency`, `Trade name`, `Estimated Cost (< 750 EUR)`, `Actual Cost (EUR)`, `Created date`, `Start date`, `Due date`, `Margin date`, `Parent PM WR ID` (if spawned from a PM Follow-up).
  * Group Box 2 (`Work Location`): `Room code`, `Level name`, `bl id`, `Problem location`.
  * Group Box 3 (`Equipment`): `Equipment code`, `Local equipment code`, `Equipment name`, `Hierarchy Level` (`Installation / Subequipment / SubSubEquipment`).
- **Tab 2: `Labor, parts & Completion`**:
  * `Assign Craftperson` button and table (`Hourly rate`, `Working time`, `Name`, `LastName`), spare parts/materials cost rows, status buttons (`Cancel WR (27%)`, `On Hold (55%)`, `Technically Completed (78%)`, `Complete (100%)`), and a prominent **`Escalate to Long Job (>= 750 EUR at 10%)`** button (if the FJ cannot fix the problem or exceeds 750 EUR).
  * `Message text` + `Post` button for human comments.
- **Tab 3: `Attached Documents`**: `+ New WR Document` / photo upload with `Open` and `Delete` buttons.
- **Tab 4: `AuditLog & QA`**: QA Pass / To Be Corrected inspection controls.
- **Persistent Bottom `History` Accordion**: Unified stream of Human Comments (editable with visible prior version history) and Automatic System Logs (`All`, `Human Comments Only`, `Automatic Logs Only`).

### 16.3 Wide Multi-Tab `LJ Details Popup` (Long Jobs >= 750 EUR, 0% to 100% Archived)
Replace the narrow side drawer for Long Jobs with a wide Mendix-style `LJ Details Popup` modal containing a top header bar (showing `WR ID`, `Process: RFQ | RFW`, `Substatus % badge`, inline **`Act as LJ Role`** selector, and the always-available amber **`Print Yellow Page`** button) and 6 structured tabs:
- **Tab 1: `Work request details & Roles`**:
  * Group Box 1 (`Long Job Core`): `WR ID`, `Process (RFQ/RFW)`, `Work request status`, `Current Substatus (0%–100%)`, `Substatus Description`, `Trade`, `Estimated Cost (>= 750 EUR)`, `Actual Cost`, `Created Date`, `Due Date`, `Margin Date`, `Originating FJ WR ID`, `Parent PM WR ID`.
  * Group Box 2 (`Work Location & Equipment`): `bl id`, `Level name`, `Room code`, `Problem location`, and optional `Equipment` details.
  * Group Box 3 (`Assigned Trade & ESA Roles`): Auto-retrieved & editable role assignments for `ESA Trade Manager (ESA_TM)`, `ESA Cost Centre Manager (ESA_CCM)`, `Trade Manager (TRADE_TM)`, `Trade Contract Manager (TRADE_CM)`, `ESA Technical Officer (ESA_TO)`, `ESA Long Job Manager (ESA_LJM)`, `Draftsman / Drawing Office (ESA_DO)`, and `CIFM Inventory Admin (ESA_IM)`.
- **Tab 2: `Quotation, Budget & Ordering (0% - 32%)`**:
  * Interactive stage progression panel for `RFQ` (`0%`, `10%`, `20%`, `21%`, `23%`, `25%`, `26%`, `28% -> Convert RFQ to RFW 30%`) and `RFW` (`0%`, `10%`, `30%`, `31% On Hold for Budget`, `32% Work Request Ordered to Contractor`), contractor quotation breakdown table, and role-validated action buttons.
- **Tab 3: `Execution, Labor & Freeze (32% - 78%)`**:
  * `Commit (40%)`, `Work Execution (50%)`, and `On Hold / Freeze (55% for Access / Labor / Parts)` controls with automatic SLA Margin Date extension, plus `Assign Craftperson` labor table (`Hourly rate`, `Working time`, `Name`, `LastName`) and the **`Technically Completed`** button (which routes to `78%` if any Acceptance Gate is required, or directly to `94%` if no gates are required).
- **Tab 4: `Acceptances: SAT, Drawing & Inventory (78% - 94%)`**:
  * Checkboxes to configure project requirements: `Requires SAT`, `Requires Drawing/Engineering Update`, `Requires CIFM Inventory Update`.
  * Interactive Gate Cards for **Pre-SAT (`TRADE_TM`)**, **SAT (`ESA_TO`/`ESA_TM`)**, **Drawing/Engineering (`ESA_DO` Draftsman)**, and **CIFM Inventory (`ESA_IM` Inventory Admin)** with `Approve / Give OK`, `Request Review`, and `Send Invitation` buttons that dynamically transition `78% -> 79% -> 80% -> 81% -> 94% (All Acceptances Completed)` and log every action in `History`.
- **Tab 5: `Financial Closure & Yellow Page (94% - 100%)`**:
  * Step-by-step post-acceptance buttons: `94% -> 95% (Completed - Cost Info + Customer Feedback by TRADE_TM)`, `95% -> 96% (Sign Yellow Page by TRADE_CM)`, `96% -> 97% (Approve Costs by ESA_TO/ESA_TM)`, `97% -> 98% (Final Approval by ESA_TO)`, `98% -> 99% (Confirm Invoice Information by ESA_TO/ESA_CCM)`, `99% -> 100% (Confirm Payment by TRADE_CM/TRADE_TM)`, and `100% -> 100% archived`.
  * Embedded printable **Official Yellow Page Preview** showing all project metadata, cost tables, and timestamped digital signatures for every stage and acceptance gate.
- **Tab 6: `Attached Documents`**:
  * `+ New LJ Document` (quotations, redline CAD drawings, SAT protocols, invoices) with `Open` and `Delete` actions logged to `History`.
- **Persistent Bottom `History` Accordion**:
  * `Message text` + `Post` button and unified timeline with `All`, `Human Comments Only` (with `Edit` and visible prior versions), and `Automatic Logs Only`.

## 17. Dedicated Site Role Assignments Window (Main/Deputy & Notifications), Fixed/Ceiling Cost Type & Mendix LJ Action Button Matrix

### 17.1 Separate `Site Role Assignments` Window (`/site-role-assignments`)
Create a dedicated page in the main left sidebar (`Site Role Assignments` at `/site-role-assignments`) to manage and monitor exact combinations of:
- `SiteId` (`SITE-01 ESOC Darmstadt`, `SITE-02 ESTEC Noordwijk`, `SITE-03 ESRIN Frascati`)
- `PersonName` (e.g., `Mark`, `Yvonne`, `Claudia`, `Bastian`, `Lidija`, `Thomas`, `Stefan`, `Gregor`)
- `RoleCode`:
  * `ESA_TM` (ESA Trade Manager)
  * `TRADE_TM` (Trade Manager)
  * `ESA_CCM` (ESA Cost Centre Manager)
  * `TRADE_CM` (Trade Contract Manager)
  * `ESA_TO` (ESA Technical Officer)
  * `ESA_LJM` (ESA Long Job Manager)
  * `ESA_DO` (Draftsman / Drawing Engineering)
  * `ESA_IM` (CIFM Inventory Admin)
  * `ESA_LONG_JOB` (Simplified ESA Role)
  * `TRADE_LONG_JOB` (Simplified Trade Role)
- `Trade` (`Mechanical`, `Civil`, `Electrical`, `MultiTechnic`, `Cleaning`, `HeavyGang`, `Catering`, or `All` for site-wide roles)
- `AssignmentLevel`: `'Main' | 'Deputy'`
- `ReceiveNotifications`: `boolean` (`Yes` / `No`)

#### Required Default Seeded Assignments (for SITE-01 ESOC Darmstadt):
1. `Mark` | Role: `ESA Trade Manager (ESA_TM)` | Trade: `Mechanical` | Level: `Main` | Receive Notifications: `Yes`
2. `Mark` | Role: `ESA Trade Manager (ESA_TM)` | Trade: `Electrical` | Level: `Deputy` | Receive Notifications: `No`
3. `Yvonne` | Role: `ESA Trade Manager (ESA_TM)` | Trade: `Electrical` | Level: `Main` | Receive Notifications: `Yes`
4. `Claudia` | Role: `Trade Manager (TRADE_TM)` | Trade: `Mechanical` | Level: `Main` | Receive Notifications: `Yes`
5. `Bastian` | Role: `Trade Manager (TRADE_TM)` | Trade: `Mechanical` | Level: `Deputy` | Receive Notifications: `No`
- Also seed Main/Deputy assignments for `Electrical`, `Civil`, `MultiTechnic`, `Cleaning`, `HeavyGang`, `Catering` and for `ESA_TO`, `ESA_LJM`, `ESA_CCM`, `TRADE_CM`, `ESA_DO`, and `ESA_IM` so all stages 0%–100% can be tested immediately.

### 17.2 How `Site Role Assignments` Drive LJ Permissions, Auto-Population & Notifications
1. **Auto-Population on LJ Creation**:
   - When creating an LJ for a chosen `Site` and `Trade` (e.g., `Mechanical`), automatically assign the **`Main`** person for `ESA_TM` (`Mark`), `TRADE_TM` (`Claudia`), `ESA_CCM`, and `TRADE_CM`, while also listing any **`Deputy`** (`Bastian` for Mechanical `TRADE_TM`; `Mark` for Electrical `ESA_TM`) as authorized actors.
   - Display a badge showing who will receive email/system notifications (`ReceiveNotifications == true`) when the LJ changes stage.
2. **Active Person Switcher in Top Bar & LJ Action Authorization**:
   - Add an **Active Person Switcher** in the top navigation bar (e.g., `Mark`, `Yvonne`, `Claudia`, `Bastian`, `Thomas [ESA_TO]`, `Draftsman [ESA_DO]`, `Inventory [ESA_IM]`, `SiteAdmin [All Override]`).
   - A person is authorized to click an LJ stage button if they have a `Site Role Assignment` (`Main` OR `Deputy`) on that LJ's `SiteId` and `Trade` (or `All` trades) for ANY of the roles marked `'P'` in the Excel specification for that transition!
   - For example:
     * If `Mark` is selected, he can execute `ESA_TM` actions on **Mechanical** LJs (as `Main`, Notifications: Yes) AND on **Electrical** LJs (as `Deputy`, Notifications: No), but NOT on `Civil` LJs unless assigned.
     * If `Claudia` (Main) or `Bastian` (Deputy) is selected, they can execute `TRADE_TM` actions on **Mechanical** LJs (`In Progress (21%)`, `Submit for Acceptance (25%)`, `Commit (40%)`, `Technically Completed (78_80_81_94%)`, `Completed (95%)`, `Confirm payment (100%)`).

### 17.3 Long Job Cost Type (`Fixed` vs `Ceiling`)
- Add `CostType: 'Fixed' | 'Ceiling'` (`Fixed Price` vs `Ceiling Price`) to `BaseWorkRequest` / Long Jobs.
- Include the `Cost Type` (`Fixed` / `Ceiling`) selector in the **Create Long Job** modal and display/edit it in the **Long Job Details Popup**.

### 17.4 Exact Mendix-Style `Actions` Panel & Stage Buttons inside `Long job New edit` Popup
Inside the Long Job Popup (`WR` tab), render a prominent collapsible **`Actions`** panel at the top styled with clean white blue-bordered action buttons (`border border-blue-400 text-blue-600 bg-white hover:bg-blue-50 rounded px-3.5 py-2 text-sm`) matching the Mendix screenshot and `LONG_JOBS_All_Steps_summary_02072019_V7 (4).xls`:
- `Save` (keeps current substatus, permitted per Excel `P` matrix)
- `Submit to Trade (20%) (0&10)` (from RFQ `0%`, `10%` -> `20%` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`)
- `In Progress (21%)` (from RFQ `20%`, `23%` -> `21%` | Roles: `TRADE_TM`, `TRADE_LONG_JOB`)
- `Request Review (23%) (25&26)` (from RFQ `25%`, `26%` -> `23%` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`)
- `Request Review (23%) (30&31)` (from RFW `30%`, `31%` -> `23%` | Roles: `ESA_TO`)
- `Submit for Acceptance (25%) (0_10)` (from RFQ `0%`, `10%` -> `25%` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`)
- `Submit for Acceptance (25%) (20_23)` (from RFQ `20%`, `23%` -> `25%` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`)
- `Submit for Acceptance (25%) (21)` (from RFQ `21%` -> `25%` | Roles: `TRADE_TM`, `TRADE_LONG_JOB`)
- `Submit to User for Acceptance (26%) (25)` (from RFQ `25%` -> `26%` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`)
- `Cancel (27%) (23,0,10)` (from RFQ `0%`, `10%`, `20%`, `21%`, `23%` & RFW `0%`, `10%` -> `27%` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`)
- `Accept (28%) (25, 26)` (from RFQ `25%`, `26%` -> `28%` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`)
- `Reject (29%) (25, 26)` (from RFQ `25%`, `26%` -> `29%` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`)
- `Reject (29%) (30, 31)` (from RFW `30%`, `31%` -> `29%` | Roles: `ESA_TO`)
- `Accept & Convert to RFW 30%` (from RFQ `25%`, `28%` -> `30% RFW` and RFW `0%`, `10%` `Submit for Approval (30%)` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `ESA_LONG_JOB`)
- `On Hold for Budget (31%) (30)` (from RFW `30%`, `31%` -> `31%` | Roles: `ESA_TO`)
- `Approve & Order (32%) (30,31)` (from RFW `30%`, `31%` -> `32%` | Roles: `ESA_TO`)
- `Commit (40%) (32)` (from RFW `32%` -> `40%` | Roles: `TRADE_TM`, `TRADE_LONG_JOB`)
- `In Progress (50%) (40)` (from RFW `40%`, `55%` -> `50%` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`)
- `On Hold for Access / Labor / Parts (55%) (40_50)` (from RFW `40%`, `50%` -> `55%` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LJM`, `TRADE_TM`, `ESA_LONG_JOB`, `TRADE_LONG_JOB`)
- `Technically Completed (78_80_81_94%) (50_55)` (from RFW `40%`, `50%`, `55%` -> `78%` if any acceptance gate is required, else `94%` | Roles: `TRADE_TM`, `TRADE_LONG_JOB`, plus `ESA_IM` at `50%`)
- `78%–81%` Acceptance Actions:
  * `Approve Pre-SAT (79%) (78)` (`TRADE_TM`, `TRADE_LONG_JOB`)
  * `Send Invitation (80%) (78_79_81)` (`TRADE_TM`, `TRADE_LONG_JOB` for SAT, Drawing, or CIFM Inventory)
  * `Request Review (78_79_80_81)` (`ESA_TO`, `ESA_TM`, `ESA_DO`, `ESA_IM`, `ESA_LONG_JOB`)
  * `Approve SAT (81_94%) (79_80)` (`ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`)
  * `Approve Drawing/Engineering (78_79_80_81 -> 94%)` (`ESA_DO`, `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`)
  * `Approve CIFM Inventory (78_79_80_81 -> 94%)` (`ESA_IM`, `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`)
- `Completed (95%) (94)` (from RFW `94%` -> `95%` | Roles: `TRADE_TM`, `TRADE_LONG_JOB`)
- `Sign Yellow Page (96%) (95)` (from RFW `95%` -> `96%` | Roles: `TRADE_CM`, `TRADE_LONG_JOB`)
- `Approve Costs (97%) (96)` (from RFW `96%` -> `97%` | Roles: `ESA_TO`, `ESA_TM`, `ESA_LONG_JOB`)
- `Final Approval (98%) (97)` (from RFW `97%` -> `98%` | Roles: `ESA_TO`)
- `Confirm Invoice Information (99%) (98)` (from RFW `98%` -> `99%` | Roles: `ESA_TO`, `ESA_CCM`, `ESA_LONG_JOB`)
- `Confirm payment (100%) (99)` (from RFW `99%` -> `100%` | Roles: `TRADE_CM`, `TRADE_TM`, `TRADE_LONG_JOB`)
- `Manual Archiving (100% archived) (100)` (from RFW `100%` -> `100% archived`)

Include a toggle in the `Actions` header:
1. **`Filter by Current Stage & Active Person's Role (Default)`**: Shows ONLY the buttons allowed at the current substatus for the active user's `Site Role Assignment` (`Main` or `Deputy` on that Site + Trade).
2. **`Show All Mendix Buttons (Overview Mode)`**: Shows the entire Mendix button grid from the screenshot so the user can see all buttons and which stages/roles unlock them.

## 18. Full-Stack Integration & Persistence Upgrade

### 18.1 Disk-Backed State and Offline Synchronization
- The web portal exposes `/api/cafm-state` for the complete platform state, persisted on disk in `.data/cafm-db.json` or an equivalent SQLite database as well as cached in browser storage. The mobile app at `http://localhost:3001` can access the portal at `http://localhost:3000` through explicitly configured CORS.
- State includes sites and locations, equipment hierarchy, classical trades, site role assignments including Main/Deputy and notification preferences, blueprints, schedules, craftspeople, and PM/FJ/LJ work requests including history and checklist history.
- Web changes become available to mobile, and offline checklist answers, evidence, work sessions and follow-up work requests synchronize back to web. Both manual and background synchronization must retain unsent changes on failure and report conflicts rather than silently overwrite concurrent changes or report simulated success.
- Disk persistence and the sync API must preserve site isolation and access controls; CORS is not authentication. Writes must be validated and crash-safe, and concurrent clients must not lose changes.
- Local development on localhost uses a publicly known fallback token unless a shared token is configured; non-development mode requires explicit configuration. CORS permits only `http://localhost:3000` and `http://localhost:3001`; clients send `x-cafm-site-id` and `x-cafm-person`. These selectors and the browser-visible token are not authenticated identities or production site authorization. Do not expose the demo server to untrusted networks; Firebase-backed authentication and authorization remain necessary for production.

### 18.2 Live CAD Room Extraction
- `/api/cad-parse` accepts DXF uploads or a generated sample and invokes the Python CAD parser using `ezdxf` and Shapely. It returns room codes, net areas in square metres, GeoJSON/SVG geometry, and extracted desks.
- The locations and floor-plan views consume the results for the selected site, building and floor. Import must validate drawing units and geometry, and must not silently replace unrelated floor data.

### 18.3 Live Bulk Import and Export
- Provide downloadable `.xlsx` and CSV templates, a dry-run preview of new and changed records with row and field validation errors, and a commit operation that persists validated records. A preview must describe the actual submitted file and a commit must not report success before persistence succeeds.

## 19. Work Request UI and Data Grid

- The portal header is a single compact row. Active Person determines site-assigned roles; SiteAdmin provides the explicit all-role demo override. The role count exposes assignments on hover or focus.
- PM, FJ and LJ details use a wide dialog and a single compact tab row. The LJ Actions panel shows concise action names; its hover text identifies source stages, eligible roles and assigned people, and unavailable actions remain non-executable.
- Work request views default to an editable grid with per-column combined filters, full-details links, selection of visible rows, and a Card View alternative. Edits and bulk changes append before/after details to each request's history. Location edits preserve the building/floor/room hierarchy and clear incompatible equipment. Hidden selections are counted in the bulk bar.
- Bulk deletion moves the full request, including its deletion history entry, into the site-scoped persisted `deletedWorkRequests` archive rather than discarding its history. The mobile synchronization payload preserves this archive.
- Grid status changes use the configured `WR_Statuses`, require the Team Leader or SiteAdministrator for 100% completion, and require passed PM QA. Frozen requests and LJ workflows must be handled through their full popups. The 55% and 27% options require popup handling because they are not currently defined in the central status configuration; rejected bulk changes do not partially apply.

## 20. Compact Work Request Overview and Expanded Demo Data

- The work-request filter is collapsed by default, with quick search, active-filter count, reset, and grid/card controls in the compact header. Expanded location/equipment pickers retain parent resolution, cascading clear and site filtering; due-date filters exclude records without a due date.
- Overview table cells are read-only. Independent column filters include assigned craftsperson, and Open / Edit or double-click opens the appropriate details popup. Editable details, validated location changes and their history entries belong in that popup; existing audited bulk actions remain available through selection.
- LJ grid and card views group filtered requests by percentage by default. Each collapsible group reports descriptions, process tracks, visible count and total estimated cost; Flat List disables grouping.
- Each site's deterministic demo seed includes four buildings, twelve floors, 24 rooms, 36 equipment records in three-level trees, ten craftspeople, twelve checklists, eighteen schedules, and 77 PM/FJ/LJ requests with comments and audit entries. The seeded checklist examples cover all input types and both Boolean favourable values.
- The browser cache seed key is versioned, but older local or disk data is not automatically replaced. Reset Demo Data explicitly replaces only the active site's data using revision-checked disk persistence, updates local storage on success, and reports synchronization conflicts or failures. Reset each site separately when a new demonstration dataset is desired.

## 21. Column Controls and Equipment Overview (Partial Implementation)

- Work-request, equipment, building, floor and room overview tables support sortable column headers and persistent column ordering and visibility, with drag-and-drop and keyboard-accessible move buttons. Work-request selection and bulk actions remain available.
- The work-request toolbar replaces the duplicate top header and type navigation. Dedicated sidebar links select PM, FJ or LJ.
- The Section 21 demo seed uses globally distinct ten-digit equipment IDs and 2026-prefixed sequential work-request IDs across the three seeded sites. It includes the official 14 equipment categories and three-level parent chains. Reset remains scoped to the current site; existing saved data is not automatically rewritten.
- The equipment overview opens a site-scoped split detail panel with general and technical details, linked work-request popups, document attachments and recorded-data KPIs. Hierarchy edits validate the selected parent and existing children. Metrics that cannot be derived reliably are explicitly shown as unavailable.
- Global sequential ID allocation for newly created or offline-synchronized records, a server-enforced cross-record equipment hierarchy, equipment creation and full equipment-linked FJ/LJ creation, and calculated MTBF/MTTR/availability/health scores remain outstanding.

## 22. Equipment and Overview Usability (Partial Implementation)

- Sidebar highlighting follows the selected PM, FJ or LJ route and work-request hash. Overview tables, including the equipment-linked work-request table and CAD room list, support fixed-layout resizable columns, persistent widths, single-line ellipsis and full values in cell titles. Column sorting, filters, visibility and ordering remain available.
- Equipment defaults to the In Service filter, with all eight official statuses available through the toolbar and Status column. Legacy Active, Under Repair and Decommissioned values normalize to In Service, Repair and Out Of Service respectively; unknown statuses are rejected rather than silently converted. Saved site data is retained. The versioned seed cache continues to read older versions, and the confirmed reset replaces only the active site's persisted data.
- Equipment hierarchy levels have distinct colors and the selected record is highlighted. The Comments tab contains human comments with previous versions and automatic logs for saved equipment field and document changes. Logs and comments persist with the equipment; editing a comment is restricted to its original actor.
- The new demo seed contains all eight statuses, equipment comment history and synthetic room polygons on every site. Synthetic and generated sample CAD geometry is identified as demonstration geometry, not a surveyed floor plan. The 2D locator resolves the active site's equipment, floor and room, zooms to and highlights the room polygon, and explicitly states that the equipment's exact position is not recorded. Missing or mismatched mappings are reported.
- BIM location is unavailable: the existing BIM viewer simulates IFC loading and does not render or select mapped model elements. No synthetic BIM GUIDs or functional BIM selection are claimed. Exact equipment-coordinate placement and actual IFC loading, mapping and highlighting remain outstanding.

## 23. Dispatch and Leave Management (Partial Implementation)

- The scheduler displays the active site's stored requests and craftspeople, with day, seven-day, fourteen-day and month date ranges, trade groups, a searchable unscheduled/unassigned pool, daily capacity, approved absences, frozen and completed requests. The day view is a daily column, not an hourly timeline. Each assigned craftsperson is charged the request's full expected hours; a frozen request consumes zero capacity only inside its freeze window. Completed and cancelled requests do not consume planned capacity.
- Dispatch supports drag/drop and a pool assignment dialog. It warns for approved leave, mismatched primary trade and planned freezes; scheduling beyond a margin requires a reason and a demo site/trade manager role. Multi-craft requests share a single execution date, and moving that date requires confirmation. These checks are client-side demo controls, not server-enforced authorization.
- Approved absences are persisted per site. Creating an absence exposes overlapping assignments and offers unassignment or capacity-checked reassignment to a primary-trade peer; unresolved conflicts remain flagged. Calendar freeze settings and schedule changes append activity entries. Freeze settings do not transition the work request's central status.
- Reset Demo Data uses seed version 5 and seeds twelve craftspeople per site, dated schedules, multi-person assignments, freeze windows and absences. Existing saved state is retained and old sites without absences migrate to an empty list rather than acquiring seed leave records.
- Outstanding: the full EmployeeProfile fields and secondary trades, a shared multi-select assignment modal in all work-request popups and the bulk toolbar, mobile self-assignment of craftsperson IDs, peer suggestions during drag/drop, hourly day view, and popup-integrated freeze management. Existing `AssignedCraftpersonIds` remains the canonical assignment array to avoid unsynchronized duplicate fields.

## 24. Location Freezes and Resource Calendar (Partial Implementation)

- Location freezes are site-scoped records with a required building and optional floor/room, a local wall-clock date/time range, responsible person, description and PM/FJ/LJ permissions. The Location Freezes page supports creation, editing and deletion using the hierarchy picker and configurable overview table. The state API validates site and location references. Existing saved data is preserved; absent freeze collections migrate to empty, while Reset Demo Data loads the version 6 seed for the active site.
- Conflict checks require an assigned craftsperson and an execution interval, match the site and location hierarchy, respect work-type permissions, and use half-open time intervals. Legacy date-only assignments are treated conservatively as the full local day; due and margin dates do not define freeze windows. Warnings appear in the work-request details and scheduler, and location freezes do not prevent scheduling.
- The existing scheduler now places its pool on the right, supports showing scheduled requests and basic pool sorting/display options, and permits moving work requests with an active WR freeze. WR-specific freeze buttons have been removed from the scheduler. Existing leave and margin guardrails remain independent of location freezes.
- At the end of Section 24, intraday positioning and assignment-time integration were outstanding; Section 25 supersedes those limitations. Dedicated capacity and bulk-editor tabs remain outstanding.

## 25. Hourly Dispatch and Craftsperson Availability

- The scheduler has a WR Dispatch Calendar and a Shifts, Vacations & Trainings management tab. The calendar exposes local wall-clock hours, defaults to 06:00–20:00, supports 0–24h and individual clipping selectors, and can hide weekends in week and two-week views. Week and day headings, hourly slots, an availability legend and the right-side request pool are displayed.
- Timed assignments are stored per craftsperson in `CraftpersonAssignments`, while `AssignedCraftpersonIds` remains authoritative. Dragging to an hour preserves duration; bar handles and +/- buttons adjust in 30-minute steps, and the time editor supports multi-day intervals. Resizing previews capacity before confirmation and persists only on release. Work-request edits and leave resolution remove or move the associated timed records.
- Time intervals use local wall-clock values and half-open overlap comparisons. Capacity apportions timed work across calendar days, combines overlapping timed absences within the shift, and retains legacy date-only and untimed partial-absence compatibility. An untimed legacy partial absence is conservatively shown and checked as an all-day conflict; editing it requires explicit times.
- The availability tab edits same-day shifts, daily capacity, primary and secondary trades and manages full-day or daily partial-hour absence records. Automatic reassignment checks site, trade, shift, leave, overlapping assignments and daily capacity; otherwise the dispatcher can return affected assignments to the pool. Assignment or resizing over leave or off-shift hours requires confirmation. Location freezes remain warnings rather than blockers.
- Reset Demo Data loads the version 7 seed, including timed assignments and vacation, training and sick leave during 7–13 November 2026; existing stored site data is retained until reset. Initial calendar date/time is set after hydration.
- Limitations: shifts cannot cross midnight; multi-day partial absences use the same time range each day; the time editor is opened from a timeline bar rather than immediately after a drop. Timeline interaction and component hydration are tested without launching a browser; full-page hydration, visual layout and browser-specific behavior still require manual verification.

## 26. Scheduler Source Panel and Availability Improvements

- The absence form validates form input locally instead of relying on the shared package's runtime absence-schema export. The portal's development and production build scripts rebuild the shared schema first. Restart an already running development server after rebuilding so it loads the new package output; the state API continues to validate persisted records using the shared schema.
- The dispatch timeline keeps the craftsperson and trade group column sticky while horizontally scrolling. Hour clipping remains adjustable through the two selectors; the 0–24h preset button is removed. Craftsperson filtering supports searching, selecting individual people, selecting all and clearing the selection; selection resets on site change.
- Location Freezes CRUD is embedded as a third scheduler tab. The former `/freezes` route redirects to `/scheduler?tab=freezes`, and the separate sidebar entry is removed. The active tab is reflected in the URL.
- The right-side source panel is horizontally resizable and supports draggable cards or a sortable, horizontally scrollable list. Displayed fields and card/list mode are saved in browser localStorage. Type, contextual status, trade, building, due date, scheduled state and free-text filters apply to the source pool independently of the timeline filters. PM/FJ-only status options are shown when LJ is disabled; enabling LJ adds its quotation and acceptance stages. Work requests retain their detail-popup actions and freeze indicators.
- Each classical trade has a consistent colored badge and left border in the source panel and on timeline bars. Without browser validation, actual sticky scrolling, resizing and layout still require visual verification.

## 27. Multi-Craftsperson Dispatch and Calendar Locator

- The dispatch toolbar and WR source pool provide searchable, multi-select trade and building filters with Select All and Clear. A cleared filter selects no values; Select All includes every value, including newly added site buildings. Craftsperson filtering remains independent.
- Each assigned craftsperson can have a separate local wall-clock interval in the existing `CraftpersonAssignments` array, with `AssignedCraftpersonIds` as the authoritative membership list. Names and duration are derived from craftsperson records and interval endpoints rather than duplicated. Dropping a request or another person's bar onto a craftsperson adds or updates that person's slot without removing other assignees; existing date-only assignments are materialized before the shared date changes. Existing conflict and margin confirmations still apply.
- Scheduled requests are visible in the source pool by default. Show targets a single scheduled assignment directly or prompts for one when several exist. The calendar adjusts its date, weekend and hour clipping, craftsperson, trade, building, availability, type and status filters; it expands the trade group, scrolls to the assignment, and highlights its lane and bar for five seconds or until another click. Legacy date-only assignments use their existing inferred interval.
- Reset Demo Data loads the version 8 site seed with multiple independent assignments on two PM requests and an LJ per site. Existing data remains intact until reset. Timeline positioning, scrolling and multi-select behavior are covered by component tests without launching a browser; manual visual verification is still needed.

## 28. Dispatch and Workforce Upgrade (partial)

- The source pool offers Unscheduled, Scheduled, and Scheduled & Unscheduled filters. A scheduled request has at least one effective timed assignment, including a legacy date-only assignment. Weekends are hidden by default in week, two-week and month views.
- Pool items and timeline bars use a compact two-hour drag image. The timeline retains edge resizing and provides an unschedule action for each assignee, including in the time editor. Unassignment is audited, preserves other people's intervals, and retains recorded labor time; zero-time labor entries for the removed person are discarded.
- PM, FJ and LJ labor tabs share a sortable, filterable table based on assignments and legacy labor. It permits editing actual minutes and rate, displays planned times, estimated cost and availability/freeze warnings, and links a scheduled person to an isolated, highlighted scheduler view. A stale focus link locates the current assignment and informs the user when it has moved. Clearing isolation restores the other calendar work.
- The enterprise workforce package, including shift types, overnight shift capacity, roster overrides, bulk operations, detail drawer and workforce audit, remains unimplemented. Demo seed version 8 is unchanged; it does not contain the requested shift mix or new leave records.

## 29. History and Calendar Freeze Visibility (partial)

- PM, FJ and LJ history panels start at 190 pixels and can be resized using the top drag handle or keyboard, or expanded to 75% of the popup height and restored. A comment composer is available at the top of each history panel on every tab. Activity, checklist history, and equipment comments are displayed newest first by timestamp, including prior comment versions.
- The dispatch calendar includes a sticky Location Freezes band with hour-clipped bars for existing single-location freezes at the active site. Hovering, focusing or selecting a bar highlights affected scheduled assignments; selection shows details and allowed work-request types.
- Multi-location freezes are supported as described in Section 30. The requested craftsperson overview/detail workspace, shift presets, roster, overnight capacity and audit package remain unimplemented; the seed version has not been bumped.

## 30. Multi-location Freezes and Pool Columns (partial)

- Freeze records may specify `buildingIds`, `floorIds`, and `roomIds`; legacy single-location records retain their original hierarchical matching and can be edited without changing their scope. The location pickers allow multi-selection, parent inclusion, top-down filtering and cascading removal. Multi-location freezes match any listed building ID, floor name or room code at the same site, as requested. Floor names and room codes are not globally unique in the location hierarchy, and including parent buildings makes the freeze apply to those whole buildings; the editor warns about this broad scope.
- The calendar freeze band and location warning surfaces display the selected locations. The state API validates selected locations within the site before accepting updates.
- The WR pool supports persistent field visibility, order and list-column widths, shared between card and list views. List headers offer ordering, sorting and resize controls.
- The unified craftsperson shift workspace and its date-specific/overnight scheduling behavior have not been implemented. Existing scheduler and SmartPM workforce views remain in place.

## 34. Technical Audit Follow-up and Reporting

- A failed selected audit can atomically create an FJ or LJ corrective follow-up linked by `OriginatingWR_ID` (and `ParentPM_WR_ID` for a PM). It inherits the parent's site, location, equipment and trade, starts at the configured corrective 50% status, and is recorded in both requests' activity. The job type is an inspector selection, not an automatic cost estimate. QA follow-up numbers use site-partitioned six-digit sequences for the current year, with a cross-site collision check on disk commit.
- Inspector checklist findings are appended to checklist history and WR activity; QA photos are saved with their own activity entry. Both require the revision-checked disk sync. Photos are stored inline in the state and subject to the state API's size limit.
- The shared QA dashboard groups completed requests by month or week. Its compliance bars count completed inspections separately from pending selections; its pass-rate breakdown excludes pending selections and treats corrected or verified failures as rework. Older records without a recorded completion date use their last update or creation date, so historical period attribution is approximate. Open-issue age uses the recorded inspection timestamp.

## 35. Staged QA Selection and Inspector Permissions

- Each site's saved state contains inspector assignments by person, trade and work-request type, and an ordered failure-reason list. Existing site states receive the demo defaults when loaded; a Site Administrator can edit inspector assignments and an assigned inspector can maintain failure reasons. These checks use the demo person switcher and are application-level controls, not a substitute for server-enforced authentication.
- 78% and 100% requests can be staged, unselected, or confirmed for inspection. Confirming records the inspector in activity; only confirmed inspections expose verdict controls. Quotas count staged, confirmed and inspected requests, with reopened failures retained in their original completion cohort. Random selection targets the remaining overall gap within selected filters and balances trade and type selection percentages. If permissions or available candidates cannot fill the requested gap, no selections are committed and the error is displayed.
- On failure, a predefined reason is required and reopening is enabled by default. Reopening validates the configured 50% status and records an issued status with the `Re-opened (50% - QA Failed)` substatus; the inspector can instead retain the existing status. Existing holds must be resolved or explicitly overridden before reopening. Open QA rework must be verified before closing. A QA confirmation or correction does not bypass the normal work-request closing gates.
- Browser quota errors do not display a storage banner. Disk synchronization still reports connectivity and conflict errors; unsynchronized changes that could not be cached can be lost on reload.
- QA actions update the displayed snapshot optimistically after synchronization and revision checks, then commit it to disk. A failed disk write rolls back the optimistic change when no newer local edits exist; concurrent edits are retained and flagged for conflict resolution. A browser-cache error after a successful disk commit is reported separately and does not undo the committed action.

## 36. QA Verdict and Scope Refinement

- The 5% QA audit pool, selection, verdicts, quota and BI include only PM and FJ requests. LJs follow their own acceptance workflow; existing LJ QA data is retained for historical integrity but is excluded from QA views and does not block LJ closure. New demo LJ records have no QA audit.
- Failure requires a predefined reason or inspector notes. By default, the configured 50% Issued status is restored with the `Re-opened (50% - QA Failed)` substatus; inspectors may keep the existing status instead. Optional corrective follow-ups are FJs. Existing holds must be resolved or reopening explicitly overridden. Failed audits require a submitted correction before verification.
- Inspectors and site administrators manage ordered failure reasons in the dedicated Technical Audits tab. Audit photos may be added or removed by an authorized inspector, with each change recorded in activity. The shared verdict and checklist components provide validation and save feedback in both the audit drawer and work-request popups.

## 37. Mobile and Web Mega-App Upgrade: Part 1

- Work requests may contain `timeSessions`, `laborEntries`, `todoSteps` and `roughScopeNotes`; legacy `MobileWorkSessions` and `CraftpersonLabor` remain readable. Effective labor time uses team leader override, then technician opinion, then recorded timer minutes. Existing legacy working time without session details is displayed as recorded time for compatibility. Labor costs shown in the table are calculated from effective minutes and hourly rate and do not replace the WR's total actual cost.
- On mobile, a technician may start and stop multiple offline-persisted timers, record an opinion on a request already at 78%, and save FJ/LJ step findings and photos. The existing sync queue uploads the work request with revision conflict detection; running timers survive reload. A technician identifier without a matching labor record is displayed as its ID and starts with a zero hourly rate until a rate is entered. This part does not add a mobile transition to 78%.
- FJ and LJ popups have a technician task builder. The locally generated suggestions use rule-based scope splitting, not an external AI model, and must be reviewed for the equipment, permits and safety requirements. Team Leaders and Site Administrators can edit steps and override labor time; changes and assignments are recorded in activity. Application roles use the demo person switcher rather than server-enforced authentication.
- Fresh Section 20 demo seeds include FJ/LJ tasks and example completed time sessions; previously persisted work requests are not silently replaced or filled with fabricated history. An explicit demo reset recreates the seed.

## 38. Mobile and Web Mega-App Upgrade: Part 2

- The mobile site and technician selectors use the site's synchronized craftsperson directory. My WRs includes assignments by craftsperson or user ID regardless of trade; unassigned work is limited by the selected technician's VPA trades and buildings. Both queues offer PM/FJ/LJ type filters and the advanced trade filter uses the profile's VPA trades.
- Opening a request shows an execution hub with location and equipment, scheduling, QA rework and current location-freeze warnings. Timers persist individual start/stop sessions locally, including across navigation and restarts, and synchronize through the offline queue. Completing work at 78% requires an opinion time, no running personal timer or blocking freeze, the configured status, and completed required PM answers with failure evidence or completed FJ/LJ tasks. Long jobs remain on their RFW execution and acceptance workflow.
- PM checklists and FJ/LJ task lists provide step navigation and list mode, incremental offline saves, comments, photos and linked FJ creation. Unsaved photo reads and save failures prevent leaving the checklist. PM answer changes and completion are recorded in checklist history and step audit logs. The sync bridge applies queued WR revisions in causal baseline order; conflicting portal changes are retained locally and reported for resolution rather than silently overwritten.
- Technician identities and site selection remain part of the local demo experience, not authenticated user authorization. Technician and freeze context is available offline after a successful synchronization for that site. Photos are stored as data URLs and each selected image is limited to 2 MB; server state size limits still apply.

## 39. Mobile and Web Mega-App Upgrade: Part 3

- Mobile PM answers show favourable or unfavourable feedback for each answered step, including numeric thresholds and failure-triggering options. Comments, multiple step photos and linked FJ creation are available from the checklist. FJ/LJ tasks can be checked or unchecked independently of their favourable finding; comments and multiple before/after photos are retained with each step.
- FJ/LJ checklist definition is restricted to authorized web users; mobile provides execution only. The web builder uses local rule-based suggestions, not an external AI service, and suggestions require safety review. Capability controls use demo profiles, not authenticated roles.
- Opening the 78% confirmation stops the selected technician's running timer and persists that session before displaying recorded minutes and the separate opinion field. Co-worker minutes are stored as opinion time in labor entries, preserving existing timer values and team-leader overrides; craftsperson IDs are added to the existing assignment list. Completion and the recorded time, opinion, co-workers and optional note are recorded in WR activity.
- Completion and linked FJ creation attempt immediate synchronization after local persistence. If offline or a sync conflict occurs, the UI reports that the change remains queued locally; it does not claim that the portal was updated. Existing freeze, checklist and LJ workflow gates remain in effect. Photo ordering is retained, but photos do not carry a structured before/after label.

## 40. VPA Profiles and Granular Demo Capabilities

- Each site can store user access profiles with multi-trade and building VPA scopes, audit trade and request-type scopes, and granular capability flags. The site role assignments workspace offers a profile matrix, trade and building selectors, and capability presets alongside the existing Long Job role assignments. Reset Demo Data recreates the seeded profiles; older server state without profiles is migrated from its existing users and craftspeople and synchronized with revision checks. An existing profile list, including an empty one, is preserved.
- The mobile queue uses the selected craftsperson's profile for unassigned work, while assigned requests remain accessible regardless of trade or building. Location and equipment selection is scoped to profile buildings and equipment primary trades; equipment without a primary trade is excluded. Follow-up creation, claim and completion use the corresponding capability flags. Profile context is available offline after synchronization.
- The portal applies profile checks to the work-request overview, selected SmartPM, QA, scheduler and popup actions. These controls are not comprehensive across all asset, workforce, freeze and other portal workflows.
- **Security limitation:** Person and technician selectors are unauthenticated demo identities. The state API uses a shared sync token and does not authorize an individual user's VPA or capabilities; clients with access to that token can read and modify site state directly. These application-level controls are not an enterprise security boundary. Production enforcement requires authenticated identities and server-side authorization on every read and mutation, including offline synchronization.

## 41. Role Capability Blueprints

- Each site maintains role definitions and assigns one or more roles to a person. Effective boolean capabilities and audit scopes are the union of assigned roles; role edits update profile permissions for web and offline mobile synchronization. Custom variants can be cloned from a role or created for a person. Removing an assigned variant is blocked until it is unassigned.
- Existing profiles without role assignments are migrated without changing their permissions, using a custom role when no default matches. Known role-title placeholders are removed from the profile directory. Migration uses the existing revision-checked sync; demo reset replaces site data.
- Super Admin governance initializes an empty site with demo data using its current revision. A site with missing or invalid data, a conflicting write, or unavailable synchronization reports an error rather than overwriting it.
- The identity switcher and shared sync token remain unauthenticated demo mechanisms; role definitions and UI governance do not provide server-side authorization.

## 42. Mobile Concurrent Timers and Checklist Gate

- A technician must have an open timer session on a PM, FJ or LJ before editing its checklist or to-do steps. The execution hub can start the timer and open the checklist in one action. If synchronization ends the session while the checklist is open, editing is locked until timing is restarted; unsaved progress can still be saved and the view exited.
- Multiple work requests can be timed concurrently. Open and completed sessions remain authoritative on each offline work request and synchronize through the existing revision-checked queue. A per-site localStorage index is rebuilt from the offline requests for quick inspection; it does not replace them as the source of truth. Stopping a session records at least one minute and preserves the technician's opinion and team-leader override.
- The mobile header includes a running-timers bar, and the Timers tab lists running sessions and sessions completed today for the selected site and technician. Timer cards open the work request hub and focus its stopwatch. Navigation out of a checklist waits for its pending save and refuses to discard an in-progress photo read or failed save.

## 43. Mobile Schedule Agenda and Field Escalations

- My WRs groups the selected technician's assignments by overdue, today, upcoming date and unscheduled work, with schedule filters. Planned slots use site-local wall-clock time; a date-only assignment becomes overdue after its date. Schedule timing never prevents starting work, and an early start is recorded in WR activity.
- Technicians can report access, tools, parts, delays and other issues with an urgency and required comment. Reports are saved locally before an immediate synchronization attempt. When offline or conflicting, the device reports that the update remains queued and advises direct contact. The dispatch calendar displays open and acknowledged updates, prioritizes urgent blockers, and permits scheduling-authorized users to reply, acknowledge or resolve through a revision-checked commit. Replies appear on the technician's WR after synchronization. Background mobile synchronization is attempted every five seconds when online.
- New demo seeds include two example field alerts per site; existing saved data is not modified to fabricate reports. Reset Demo Data replaces the site state with fresh examples. These notifications are not a guaranteed real-time communication channel, and the UI explicitly prompts technicians to call or speak to their Team Leader when blocked. Demo identities and capabilities do not constitute server-side authorization.

## 44. Mobile Time Confirmation and Technician Step Builder

- Mobile choice buttons visibly indicate their selection. The execution hub and completion dialog display human-readable planned and recorded session ranges. Completion requires confirmation of the displayed time; a blank opinion uses the recorded minutes, while a valid explicit opinion and any team-leader override retain their existing precedence. A changed time or assignment requires renewed confirmation.
- FJ and LJ checklist builders on the web offer an editable context prompt and a count of 2–12. They produce exactly that many **local rule-based suggestions**, not AI-generated instructions: labelled context fields inform template text and the full edited prompt is retained as the first step's instruction. A qualified technician must review the brief, steps and safety requirements. Regeneration explicitly confirms replacement of prior steps and their evidence, checks the request and checklist have not changed, and logs the replacement. The portal commits with revision checks.

## 45. Checklist Definition and Execution Boundaries

- Mobile checklists are execution-only for every selected identity. Technicians may answer steps, record findings, comments and photos, and create follow-up FJs; they cannot add, edit, reorder, delete or regenerate checklist structure. An empty FJ/LJ checklist displays a read-only notice.
- Web checklist definition requires the corresponding capability granted by a Team Leader, Technical Officer, Site Administrator or Super Admin role. Craftperson and QA Inspector roles cannot grant definition capabilities; saved definitions and profile permissions are normalized when loaded. A person assigned both a craftsperson role and an eligible role retains only the definition permissions granted by the eligible role. Web FJ/LJ execution responses do not alter step structure.
- These are client-side demo controls, not server-side authorization. The shared sync token and unauthenticated identity selectors do not prevent a direct API client from changing checklist data.

## 46. Staged Technical Audit Reports

- PM and FJ inspection pass/fail decisions are staged without changing the work-request percentage or creating corrective work. Inspectors can unstage and edit decisions or adjust permitted reopen and follow-up options. The inspection table and checklist drawer scroll independently.
- Tab 5 reviews the site batch and records an executive note and recipients. Finalization checks the current inspector's trade, building, work-request type and action permissions for every item, applies existing QA and configured status rules, reserves distinct follow-up IDs and persists all verdicts, follow-ups and the report in one revision-checked site snapshot. A conflict rejects the batch. QA pass closes a 78% request only when the existing role and status-transition rules permit it; otherwise its percentage remains unchanged.
- Reports are archived per site and shown in-app to matching addressed identities on the dashboard and scheduler. Custom names and email addresses are stored as recipients, but no email or external notification is delivered. Identity and permission checks remain client-side demo controls, not server-side authorization.

## 47. QA Rework Monitoring and Team Leader Challenges

- The technical-audits workspace filters tabs by the active profile and capabilities. The inspector card allows authorized users to stage edits to previous verdicts; existing final outcomes remain recoverable by removing the staged edit. A draft on a 50% rework request preserves its failed status so technicians can continue working. Batch finalization still requires 78% or 100% and rechecks scope and permissions.
- Rework monitoring shows checklist evidence, time sessions, comments and challenge history. Site-scoped Team Leaders or administrators can challenge a 50% QA reopening. Opening a request never marks a challenge read: an inspector must explicitly acknowledge each unread challenge. Resolution requires a response, a read acknowledgement, no staged verdict, and no other pending challenge. Acceptance uses the configured 100% status; rejection uses the configured 50% status and requires reopen permission. Both reject frozen requests.
- An authorized inspector can re-check work after the team reaches 78%, provided no challenge or verdict draft remains pending. Passing sets the configured 100% status and QA verified; failing requires a note and reopen capability, increments the reinspection counter and uses the configured 50% status. Both decisions are logged. These explicit inspector actions grant QA authority to close at 100%; they do not change unrelated WR closing flows.
- The commit interface has separate review, recipient and preview cards; analytics and the in-app report archive are separate. Reset Demo Data loads the version 15 seed with an unread challenge and a 78% re-check example per site; existing saved data is not automatically replaced. No external message delivery or server-side identity authorization is provided.

## 48. Inspector-Only Queue and Post-Commit Challenges

- Selecting completed PM/FJ work requests manually, randomly or by QR sends them directly to `ToBeInspected`. Legacy `SelectedForAudit` records are normalized on hydration. The inspection queue shows only uncommitted inspections; individual or bulk removal clears their uncommitted verdict drafts. Previously committed verdict edits retain their committed status and appear in the report batch rather than the queue.
- QA capability resolution strips audit permissions and trade/type scope from Team Leader, Craftperson, Senior Craftperson and other non-inspector roles. An explicitly assigned QA Inspector role, or a Super Admin role, is required in addition to the corresponding inspection capability. Site Administrators can be explicitly assigned the QA Inspector role; site administration alone does not grant inspection. Existing profiles and role definitions are normalized when loaded, while mixed-role users retain permissions actually granted by their inspector role.
- Team Leaders may challenge only a committed 50% QA failure with no staged edit; challenge history is retained, not silently deleted. Uncommitted selections cannot create challenges. The inspector card no longer displays correction comments. Reset Demo Data loads the version 16 seed; previously saved user records and work-request history are preserved. These remain client-side demo controls, not server-enforced authentication.

## 49. Technical Audit & Assurance — Section 47, Part 1

- Audit campaigns, findings and inspection routes are separate from work-request QA audits and are persisted in the site-scoped CAFM snapshot. Fresh demo data and Reset Demo Data contain three campaigns per site and 18 example findings per site. Existing snapshots without these fields start with empty assurance collections; they are not replaced with demo records. The example intelligence flags are illustrative, not AI-generated decisions, and work-request matches are based on the same equipment and status.
- Discovery dates and deadlines are UTC calendar dates: N4 is immediate, with the 24-hour boundary at the start of the next UTC day; N3, N2 and N1 are due 90, 365 and 730 days after discovery, respectively, and become overdue after their due date. N0 has no action deadline. Overdue status is computed live and excludes closed or archived findings.
- The overview, campaign workflow, persisted asset inspection routes and finding register operate within the active site. Campaign creation derives building and system scope from selected registry assets and creates one route entry per asset on the campaign start date. Inspectors can record accessibility without a finding or log a finding against a route; inaccessible routes remain planned until accessible inspection is recorded. A newly created campaign's zero ratings mean not yet scored; no automatic score is inferred from individual findings. Campaign stage changes and creations use revision-checked snapshots.
- The workspace's change controls require the active QA Inspector capability and profile. As elsewhere in the demo, identity and permissions are client-side controls, not server-enforced authentication.

## 50. Technical Audit & Assurance — Section 47, Part 2

- The validation workbench compares findings with the live registry, related requests and other findings. Duplicate and related-work alerts are deterministic heuristics, not an AI model; recent completion candidates use the request's last update within 30 days, not a verified completion timestamp. Recommendations must be reviewed and classified by a person with justification. Rejected findings remain searchable and retain their audit trail.
- Validated actionable findings can create FJ/LJ work, or a collective job for findings sharing a room and trade, using the configured 50% corrective status. Each finding becomes a technician to-do; its observation, remedy, urgency, deadline and photo references are carried to the work request. The creator must also have the relevant WR creation capability. N1/N2 findings can be added to an existing unfrozen open PM with checklist-definition permission; the original blueprint is not modified. Investment proposals are stored on findings, not represented as approved or funded projects.
- Site snapshot writes reconcile linked WRs at 78% and subsequent completion/acceptance stages through 100% into work-completed/awaiting-evidence, including mobile sync. If the WR reopens below 78% before verification, evidence acceptance is invalidated and the finding returns to work-in-progress. Completion never automatically closes a finding. Reviewers separately accept or reject evidence and then explicitly verify it. Low-risk verification is limited to N1/N2 with accepted before/after photo references and measurements; external and next-inspection verification require the reviewer to confirm those events in their notes.
- The condition map displays stored room polygons and approximate room-centre asset markers, not surveyed equipment positions or navigable routes. Demo and sample CAD geometry remains marked as such. BIM GlobalId and drawing revision can be maintained on the equipment registry with equipment-management permission, but the existing BIM viewport does not render a real IFC model. There is no inferred drawing revision, external AI service, external sign-off verification or server-side user authentication.

## 51. Technical Audit & Assurance — Section 47, Part 3

- Trends use only accepted contractor-responsible findings, excluding unclassified findings, owner responsibility, duplicates and archived/rejected findings. Inspection denominators count distinct completed campaign/asset pairs. Evidence acceptance uses recorded review events; closure duration runs from discovery to independent verification in UTC calendar days. A finding is evaluated for SLA when verified or past the configured target; unexpired open findings do not inflate compliance. The illustrative net amount is on-time verified findings multiplied by the per-finding bonus, less evaluated noncompliant findings multiplied by the per-finding malus. Both rates default to zero and must not be treated as an agreed contract or invoice.
- Site settings configure future finding deadlines, SLA targets, illustrative financial weights and whether the existing controlled-low-risk verification option is available. Existing deadlines are not rewritten. N0 has no deadline. The N4 cutoff is the start of the target UTC day; other urgency deadlines run through their target UTC day. Low-risk closure remains a deliberate reviewer action, not an unattended auto-close.
- Site checkpoint libraries are independent of PM blueprints; changing a library does not alter historical inspections. Fresh demo resets contain example categories, while old saved snapshots are not overwritten. PDF reports are generated outputs; the structured finding register remains authoritative. Spreadsheet rows are staged and approved individually before revision-checked import into pending technical validation. The importer matches exact equipment codes and requires an in-scope asset and explicit urgency, condition and operation; unknown contractor information must be corrected by the reviewer. PDF upload creates a blank manual-transcription stage; the PDF is not stored or parsed, and no AI extraction or fuzzy asset matching is provided.
- Mobile auditors can load site campaigns, routes and templates when online, then record signed findings and images offline in the IndexedDB sync queue. Sync checks the current site, inspector profile, trade/building scope, campaign and equipment location, rejects conflicts without discarding local work, and uses mutation IDs for retry safety. Selected route results update completion and accessibility on sync. QR image decoding requires native BarcodeDetector support; otherwise manual lookup is available. NFC is simulated. The floor plan picker uses stored room polygons and room-centre pins, not surveyed equipment positions. Inspector identity and permissions remain demo client controls rather than server-authenticated identity.

## 52. Sophia Equipment Checkpoint Sheets — Section 48

- Checkpoint sheets and templates are stored in the site snapshot under `auditAssurance`; completed sheets retain their scoring configuration and are read-only. The seed includes all 22 named AHU checkpoints, with Antifreeze and Pump marked NA for the 20-applicable-checkpoint Rosetta example. The example uses 15 N0 checkpoints, four N1 checkpoints and one N2 checkpoint. Reset Demo Data loads the version 17 seed; previous snapshots are retained and do not receive fabricated sheets.
- The illustrative KMIS calculation multiplies each checkpoint weight by its classification multiplier, sums the weighted classification totals, divides the sum of those totals times their point values by the sum of the scored totals, multiplies by the configurable calibration factor, rounds and clamps to 0–100. The default multipliers are 1, 0.9375, 1, 1, 1 for N0–N4; points are 100, 45, 0, -50, -100; calibration is 0.9231460674. Thus Rosetta displays 15.00, 3.75, 1.00 and 78%. This calibration is illustrative, not a contractual or independently verified KMIS formula. NV, ST and NA are counts excluded from the denominator. A sheet with no positive scored weight displays “Not scored”; its numeric persisted score is a zero sentinel and it does not overwrite the equipment rating.
- By default a completed sheet creates pending-validation findings for N2–N4 and N1 checkpoints with comments; each classification's generation rule can be disabled. Finding IDs link to the originating checkpoint; subsequent technical validation remains mandatory. The sheet, findings, asset rating and route progress are saved together. Inaccessible routes remain planned. Default contractor attribution and remedy are review prompts, not confirmed responsibility or completed work. Completed sheets cannot currently be revised in place.
- The web schedule allows an inspector to select a route and an appropriate template; campaign and finding drill-down views link to the schedule. The mobile app uses an assigned route and queues a complete sheet offline; synchronization rechecks inspector scope, campaign, location, route, template and current scoring configuration, retaining conflicting entries on the device. Retry IDs avoid applying a queued sheet twice. Only the AHU checkpoint template is seeded; additional equipment-category templates are not yet provided. Identity and authorization remain demo client controls rather than server-authenticated identity.

## 58. V8 Checklist Signals, Follow-Up Linkage and Completed Mobile Review

- Mobile release V8 uses the `cafm-mobile-v8:` service-worker cache namespace. Filters are live: changing or dismissing the sheet retains the current criteria. The sheet sits above navigation, and Done closes it without a separate apply step. Percentage keys normalize numeric and text representations; explicit substatus selections never fall back to active work. WR IDs match case-insensitive trimmed substrings, including legacy identifier aliases. List, compact and calendar views (including undated WRs) use the same filtered pool and schedule criteria; tab counters use that exact pool. Empty results offer Reset Filters.
- The web overview places Signals / Alerts beside Substatus %. Unfavourable counts use the same recorded finding evaluation as checklist review: current result `passed` takes precedence over completed instance `IsFailed`, with technician to-do findings supported for FJ/LJ. Toolbar toggles filter the current site, VPA scope, queue and overview criteria in both grid and card views. Unfavourable badges open Checklist - Smart PM directly, and PM follow-up badges open PM Follow-up directly. Their tab headers show counts. FJ/LJ retain their existing execution tabs and gain a checklist review tab.
- Follow-up lookup supports `ParentPM_WR_ID`, `ParentWR_ID`, `parentWrId`, `sourcePmWrId`, `OriginWR_ID`, `OriginatingWR_ID` and the PM's `FollowUpFJIds`, without crossing sites. New PM follow-ups stamp the canonical parent aliases, optional originating checklist step ID/label, and both timestamp spellings on parent and child. Mobile writes both records and queue mutations in one IndexedDB transaction with baseline conflict checks; synchronization still uses the existing conflict-retaining protocol. Web PM and QA creation update both records in the same snapshot. PM follow-up lists show FJ ID, title, status, percentage and step, with direct FJ navigation. FJ cards, grid signals and detail banners link back to the parent PM.
- Mobile WRs at 78% or above display an emerald completion summary, recorded-time/session summary, checklist review, comments/photos and an authorized follow-up action instead of execution controls. Completed WRs cannot start timers. Checklist review does not require timing or freeze acknowledgment. Answers are read-only by default; authorized technicians may explicitly unlock amendments only at 78%, retaining answer history and audit logs. Later approval/closed statuses remain read-only. Work at 50%/55% retains the timer and freeze-gate flow.
- Validation for this upgrade uses the unified cloud build and TypeScript checks in both applications; browser automation and test suites are not part of this verification.

## 59. V9 Nested SmartPM Cycles, Checklist Inheritance and Compliance

- Mobile release V9 uses the `cafm-mobile-v9:` service-worker cache namespace. The demo storage key advances to v20. Reset Demo Data explicitly installs the new examples; existing persisted sites are not silently replaced.
- Shared frequency ranks are `01D:1`, `01W:2`, `02W:3`, `01M:4`, `03M:5`, `06M:6`, `01Y:7`, `02Y:8`, `05Y:9`. Procedures and schedules support `frequencyCode`, `suppressionMode`, group key/name, shared anchor and collision window. An omitted mode means `suppress_and_inherit`; an empty group remains ungrouped. Schedules are authoritative; new assignments inherit procedure defaults. Explicit frequency codes take precedence over legacy Frequency/Interval.
- Only active schedules on the same site, equipment and nonempty group key form a cancelling ladder. Independent statutory tracks never cancel or get cancelled. Monthly and longer frequencies default to a 14-day collision window, weekly to 2 days, daily to zero. A collision must fall within both schedules' windows. Stable rank/date/ID ordering makes results deterministic. The shared anchor is cycle zero, with the first tick one interval later; month-end clamping always derives from the anchor, avoiding cumulative date drift.
- SmartPM and Scheduler share the pure suppression engine with demo generation. Preview supports 12/24 months and includes boundary lookahead. For a January 15 anchor, 03M/06M/01Y yield April 15 03M, July 15 06M, October 15 03M and next January 15 01Y: four WRs instead of seven. Generation plans sibling schedules before emitting any WR, including covering ticks just beyond the horizon, retains cycle deduplication and advances consumed cycles. A selected lower schedule may generate its higher covering sibling instead.
- Checklist compilation snapshots ascending lower-frequency delta steps plus the target procedure, with origin frequency and inherited flags. Higher steps may replace a lower step ID in that same ladder; replaced lower steps are omitted and the replacing step retains a readable replacement label. Duplicate step IDs or invalid replacements fail explicitly. Quarterly four checks plus two semiannual additions plus three annual additions replacing one quarterly check produce eight annual checks. Inherited steps are read-only in layered authoring; only delta steps and replacement selections are editable.
- The reconciler cancels only unstarted 50% lower-frequency duplicates, preserving timers, answers, labor and executed scopes. It links the cancelled WR to its covering WR, compiles the winner, merges absorbed frequencies, preserves immutable step audit history and records newly instantiated steps. Started/completed winners cover lower work only if their recorded scope already contains the required inherited checks. Single-equipment WRs are reconciled conservatively; multi-equipment legacy WRs are not cancelled wholesale.
- `suppressedPmOccurrences` is a validated site-scoped persisted collection with stable occurrence IDs, equipment, group, suppressed/covering frequency, target date, covering WR ID and timestamp. Web conflict merges preserve ledger entries. Mobile validates and retains the collection through API round trips and IndexedDB site context. Old saved states without this collection start with an empty ledger, not unrelated seed entries. SmartPM and equipment WR/compliance history expose the audit table and covering references.
- SmartPM includes suppression-group cards, editable mode/group/anchor/window controls, schedule assignment/movement, a ladder strip, live cycle/date/count/savings previews, a layered checklist editor, and an explicit reconcile action. PMS and PMP editors surface the same settings. Existing permission and VPA restrictions apply to these actions.
- PM rows/cards, scheduler slots and mobile card/compact lists show frequency pills and absorbed-frequency indicators. WR detail/checklist views show the total scope banner. Web checklist rows and mobile all-steps mode have origin-frequency sections; mobile step-by-step mode shows the origin pill and replacement note.
- Each site's demo still has 90 WRs (81 PM). AHU, heating boiler, chiller and diesel generator assets have 03M/06M/01Y ladders with four surviving annual-cycle WRs each and real covering references in the Q2/Q4 suppression ledger. Boiler and chiller also have independent annual statutory safety inspections. Gregor has active 50% quarterly, inherited semiannual and eight-step annual examples, with no overlapping grouped frequencies.
- Verification uses `node scripts/build-cloud.cjs` and `npx tsc --noEmit` in shared-schema, web-portal and mobile-app. No browser automation or test suites are run for this section.

## 60. V10 Blueprint-Owned PM Families and Five-Digit Orders

- Mobile release V10 uses `cafm-mobile-v10:`. Web demo storage advances to v21, retaining prior storage keys for migration; Reset Demo Data explicitly installs the new shared multi-equipment examples without silently replacing saved sites.
- This section supersedes Section 59's schedule-owned rules. Every canonical checklist blueprint declares one locked `frequencyCode` and a `blueprintMode`: `family_ladder` with `familyId`/`familyName`, or `standalone`. A family has one blueprint per frequency and one trade. Existing blueprint frequencies cannot be changed through the editor or state API; create a new blueprint instead.
- Family blueprints own delta steps. The shared `compileBlueprintChecklist` compiles all active lower-rank blueprints in the same site/family, even when those lower blueprints are not assigned to the equipment. It preserves origin-frequency/inherited markers and applies validated lower-step replacements with readable labels. Duplicate step IDs, ambiguous families and invalid replacement targets fail explicitly. Standalone checklists never participate in another family's inheritance or suppression.
- PMS orders are single-equipment blueprint assignments with a shared family anchor and optional execution-slot defaults. Canonical order IDs are `00001` through `99999`; `nextPmsOrderNumber` increments the current maximum. API reads provide a global persisted high-watermark so site-scoped creation does not reuse another site's IDs; locked writes reject concurrent allocation collisions with a refresh/retry error. Migration resolves legacy cross-site collisions and rewrites WR, checklist-instance, auto-slot and compliance references consistently.
- Blueprint rules derive compatibility Frequency/Interval and suppression fields at state boundaries and before generation; individual PMS overrides are not authoritative. Equipment-family anchors are synchronized across that machine's orders only. A second machine can reuse exactly the same blueprints with a different anchor. Standalone orders retain independent anchors. The anchor remains cycle zero; the first occurrence is one interval later.
- Suppression uses automatic windows: daily zero, weekly/biweekly two days, monthly five days, quarterly and longer fourteen days. Highest-rank assigned orders win only within the same site/equipment/family. Generated WRs carry `pmsId`, `pmFrequency`, standardized compiled checklists and assigned lower `absorbedFrequencies`. The persisted ledger exposes `suppressedPmsId`, `coveredByPmsId` and `coveredByWrId`; existing cycle deduplication and conservative execution-aware reconciliation remain in force.
- SmartPM opens with exactly four tabs: Checklist Blueprints & Families; Equipment PM Plans; All PM Schedules; WR Generator & Suppression Audit Log. The workspace provides visual family ladders, locked frequency/delta authoring, inherited previews, bulk multi-machine assignment, equipment-family anchor controls, compiled-scope previews, exact twelve-month output/savings strips, master-order filters, generation/reconciliation, compliance links and craftperson VPA management. Permission and VPA restrictions remain enforced.
- Legacy boundary schemas accept old records for deterministic migration before canonical validation. Legacy multi-equipment schedules split into single-equipment orders, with equipment-specific WR mapping. Executed checklist snapshots and step audit values are preserved. Duplicate active assignments are retained inactive with visible migration notes. Missing-equipment legacy schedules fail with an actionable error instead of inventing equipment or dropping history.
- Demo data has 42 five-digit orders and 90 WRs per site, including 81 PMs with the existing status distribution. Shared Chiller Routine Mechanical (`01M/03M/06M/01Y`), Boiler Routine Mechanical (`03M/06M/01Y`) and AHU Routine Servicing (`03M/06M/01Y`) families are reused across two machines each with January 15 / February 1 anchors. Generator Electrical Servicing has `01M/06M/01Y`; statutory annual inspections and daily technical tours are independent. Five tour rules per site retain scheduler defaults. Legacy long-ID schedules are absent from reset seeds.
- Verification uses `node scripts/build-cloud.cjs` and explicit `npx tsc --noEmit` in shared-schema, mobile-app and web-portal. No browsers or test suites are used.

## 61. V11 Audited Checklist Corrections, Location PM Plans and Forward Schedule Shifts

- Mobile V11 uses `cafm-mobile-v11:`; Web demo storage advances to v22 with legacy-key migration. Reset Demo Data explicitly installs the new examples. No saved site is silently replaced.
- A shared checklist-correction writer compares saved answer content, result, comments and evidence, not correction metadata or timestamps. Correcting a previously answered PM or FJ/LJ checklist appends `[Checklist Correction]` entries to WR activity/history, checklist history and structured step audit logs with exact old/new payloads, actor and timestamp. Modified results, step snapshots and technician steps retain `lastCorrectedBy`, `lastCorrectedAt` and `previousValue`; Web and Mobile show amber correction notes. WR timestamps are updated for synchronization. Mobile's optimistic conflict check compares answer content so its own correction metadata does not cause a false concurrent-edit conflict. Existing completion/amendment permissions remain in effect.
- Site state persists an append-only `blueprintAuditLog` with ID, site, blueprint code, action, summary, full before/after snapshots, actor and timestamp. The state API records existing-blueprint revisions, including title/hours, step addition/edit/deletion/reordering and replacement changes, retaining prior server entries rather than trusting a client to rewrite history. Blueprint editors show collapsible Blueprint Change History; Tab 4 shows blueprint revisions and WR checklist corrections beside suppression records.
- Families use sequential `FAM-001` identifiers within their site. Blueprint codes use a globally allocated four-digit sequence and locked-frequency suffix, such as `CB-0001-03M`; code previews are read-only and change suffix when the creation frequency changes. Saved frequencies remain locked. Boundary migration renames legacy codes/families and preserves schedule, WR and checklist-instance references. API high-watermarks reserve seed ranges; concurrent cross-site number conflicts fail explicitly. Reset normalizes number collisions and the Web store adopts the returned canonical state.
- PMS targets support equipment, building, floor and room. Equipment keeps one `EquipmentCodes` entry; location orders keep an empty array and identify their parents through `bl_id`, `LevelName`/`levelName` and `RoomCode`/`roomCode`. Shared helpers derive `EQ:code`, `BL:building`, `FL:building|floor` and `RM:building|floor|room` keys. Suppression, checklist inheritance, shared anchors, previews, generation, reconciliation and compliance records are scoped by site, target key and family. Canonical schema/API validation rejects incomplete or nonexistent target hierarchies. Location PMs are valid without equipment; Web WR grids/cards, scheduler source/timeline and Mobile cards/compact/calendar/details display a location target label.
- Tab 2 is Equipment & Location PM Plans, with Equipment / Locations master-list switching, target-family cards, shared phase, compiled scope and live annual output previews. Tab 3 is a sortable enterprise schedule grid with per-column inline text filters for every requested field, a pinned Select column, visibility controls, drag reordering and arrow move controls, Reset Columns and Reset Filters. Column order/visibility persist in `cafm_pms_table_prefs_v1`; storage failures are displayed.
- The assignment dialog is a wide, independently scrollable two-column workspace with a sticky anchor/summary/action footer. Blueprint search, family/standalone filtering, trade/frequency selectors and Select Entire Family combine with equipment/room/floor/building targets, target search, building/floor filtering, Select All Filtered, Clear and selection counts. Duplicate active target/blueprint orders are skipped; existing family anchors are retained. Permission and VPA restrictions apply to all listed targets and mutations.
- SmartPM no longer contains craftperson management. Tab 4 contains only generation, conservative overlap reconciliation, suppression references and blueprint/checklist change history; craftperson and default-scheduling management remain in Scheduler.
- Existing anchors are changed through Change Schedule Date / Day, not raw inline overwrites. The user identifies the current cycle and new future-effective target date and chooses Move open unstarted 50% WRs (default) or Keep issued WRs and apply from the next cycle. An exact day offset shifts the original family anchor without restarting annual/multi-year clocks. Orders persist `effectiveFromDate` and append schedule-change records with actor, old/new anchors, cutover, action and retained cycle mappings. Generation starts at or after the cutover and recognizes retained cycle identities to prevent duplicates. Started/completed WRs are never rewritten. Moved unstarted WRs receive shifted Start/Due/Margin dates, shifted auto-slots, updated cycle keys and `[Schedule Shifted]` activity.
- Reset seeds retain 90 WRs per site, including 81 PMs and the existing status distribution. Each site has 51 five-digit orders, including six location orders and six active 50% location WRs. Five distinct families are Chiller Routine Mechanical, Heating Boiler Servicing, Cleanroom AHU Servicing, Diesel Generator Servicing, and Building & Room Safety Inspections. Mechanical/electrical families reuse blueprints across two assets each; the safety family is shared across building/floor/room targets. Standalone statutory inspections/tours and five scheduler-default rules remain intact; no duplicate legacy assignments are reintroduced.
- Verification uses `node scripts/build-cloud.cjs` and `npx tsc --noEmit` in shared-schema, mobile-app and web-portal. Browsers and test suites are not run.

## 62. V12 Visit-One Cycles, Ten-Year Forecasts and Standardized Dates

- Mobile V12 uses `cafm-mobile-v12:`. Web storage advances to v23 with migration of older keys. Reset Demo Data loads 53 PMS orders and 90 WRs per site, including a reusable Diesel Generator 10-Year Major Overhaul blueprint on both generator targets.
- `10Y` is a locked blueprint/schedule frequency with 120 calendar months and rank 10. All selectors derive from the shared frequency configuration. Internal dates and sync payloads remain ISO.
- This section supersedes the cycle-zero and collision-window semantics in Sections 59-61. `cycleDate` is literally Visit #1 for the shortest assigned frequency. Site/target/family siblings share that date and `peakSlotIndex`; standalone orders remain independent. Legacy cycle-zero anchors migrate forward by the shortest assigned interval exactly once, without rewriting issued/executed WR history. Compatibility anchor fields mirror the new cycle date.
- The macro-cycle is the LCM of assigned intervals, not just the largest interval: `02Y + 05Y` spans ten years. Visit n occurs at cycleDate plus (n-1) shortest intervals. A frequency is due exactly when the normalized signed modulo of (n-peakSlotIndex) shortest intervals by its own interval is zero. Highest rank wins and all coincident lower frequencies are suppressed. Month-end dates derive from the original cycle date without cumulative drift. Fixed-day/weekly ladders and calendar-month ladders use their respective units; mixing these incompatible units in one family fails with guidance to use separate families.
- Peak selection supports a one-based visit index and derived annual-slot/multi-year-position fields. Quarterly/semiannual/annual ladders rotate as `01Y,03M,06M,03M`; `03M,01Y,03M,06M`; `06M,03M,01Y,03M`; or `03M,06M,03M,01Y` for peak positions 1-4. The shared next-occurrence helper searches actual winning visits on/after the reference date and reports visit number and executions per macro-cycle.
- Target lists show exact post-suppression annual averages. Family and standalone plan tables show Cycle Start Date (Visit #1), peak position, Next Occurrence and full-cycle savings. All PM Schedules displays true unsuppressed Next Due with ISO-based chronological sorting and formatted text filtering.
- Change Schedule Date / Day opens a wide live calculator with a cycle-date input, peak slot and multi-year peak-year controls. Preview recalculates before saving, includes per-frequency next dates/counts and every macro-cycle visit, groups multi-year output by year, and supports All/03M+/01Y+/Multi-Year filters and setting the peak directly on a visit. A monthly ten-year cycle has 120 visits and 12 WRs/year, not separate duplicate WRs for every coincident procedure.
- Applying the calculator changes future cycle phase and position together. Move shifts only unstarted 50% WRs into unique winning slots of their own PMS, preserving Start/Due/Margin offsets and automatic time windows. Keep leaves issued WRs untouched. Started/completed requests always remain unchanged. Schedule audit entries record old/new cycle dates, old/new peak positions, actor/time, effective cutover and retained identities. Generation treats retained target-family visits as consumed, preventing duplicate regeneration without claiming newly executed checklist scope.
- Shared `formatDateDDMMYYYY`, `formatDateTimeDDMMYYYY` and `formatDateRangeDDMMYYYY` render dates as DD-MM-YYYY, timestamps as DD-MM-YYYY HH:mm and ranges with both dates when needed. Reusable Web/Mobile date inputs accept/display strict DD-MM-YYYY and preserve ISO values for callbacks, with native calendar access and explicit invalid-input feedback. WRs, SmartPM, scheduling, freezes, equipment, audits, history and mobile execution use these formatters instead of locale-dependent date displays.
- Validation uses the unified production build and explicit TypeScript checks in shared-schema, Web and Mobile. No browser automation or test suites are run.

## 83. V33 State Write Coordination and Live Checklist Sync

- Mobile V33 uses the `cafm-mobile-v33:` offline cache. Checklist changes are queued in IndexedDB as they are made; the live upload is debounced for 700 ms after the last saved answer. Explicit completion and manual synchronization remain immediate.
- Disk-backed state writes wait up to five seconds for the write lock, retrying at 50–90 ms intervals and removing locks older than 15 seconds. Active writers refresh their lock; Supabase continues to use revision-based conditional writes.
- Passive web views poll for server updates without posting normalization changes. User edits retain their pending work-request IDs and changed fields across reloads. Revision and temporary lock conflicts trigger a fresh read and retry; overlapping changes to the same work request or other edited field are reported rather than silently overwritten. Legacy pending snapshots without edit metadata are backed up in browser storage rather than automatically posted.
- Mobile retries 409 and 503 responses up to four times with increasing 250 ms delays, re-reading the server and reapplying queued mutations on each attempt. Persistent conflicts and connectivity failures remain visible and unsent work stays queued.

## 84. V34 Restored V33 Synchronization and Hardened WR ID Watermarks

- The V33 state-write coordination is restored after a revert: web and mobile sync against the unified `cafm-state` backend with revision-conditional writes, and live checklist uploads remain debounced at 700 ms.
- Work request IDs use a persisted per-site high-watermark under `cafm-wr-watermark:${site}` so sequences survive reloads. `sanitizeSequenceWatermark` strips the 2026 year prefix and rejects any non-integer or sequence above 989999, returning 0 instead of crashing hydration. IDs 9899xx are reserved synthetic bands.
- `allocateWorkRequestId` allocates strictly above the normal high-watermark, wrapping to unused IDs when necessary. Synthetic IDs stay reserved but never advance the normal watermark, so seed bands and demo resets cannot inflate production sequences. Deleted work request IDs are never reissued.
- All IDs validate through `isStrictWorkRequestId`; non-conforming legacy IDs migrate to the strict 2026-prefixed 10-digit form on write.

## 85. V35 Storage Quota Recovery and Confirmed Mobile Freeze Overrides

- When IndexedDB is unavailable or the storage quota is exhausted, the mobile app falls back to a memory-backed database (`memory-db.ts`) so checklists, timers and queued mutations remain usable and sync-safe instead of silently failing. The fallback is covered by `offline-sync-safety` tests and never blocks the sync queue.
- The mobile freeze safety gate alerts technicians to active location freezes before WR execution. The override flag is mount state by design: leaving and re-entering the checklist re-locks the gate, so every freeze override must be re-confirmed.
- Confirmed overrides are audit-logged and apply only at 50% Issued status; the same gate surfaces pending clearances (ESA IT, OCC, Security, Kitchen, Newsflash) and early slot starts. Mobile advances to V35 with the `cafm-mobile-v35:` service worker cache.

## 86. V36 PM and Long Job Lifecycle Governance

- At 78% Technically Completed, PM labor and checklist answers are read-only: incoming states that change `laborEntries`, `CraftpersonLabor`, `CraftpersonAssignments`, `timeSessions`, `MobileWorkSessions`, `ChecklistResults`, `ChecklistInstances` or `ChecklistSteps` are rejected server-side (`wr-governance.ts`).
- Terminal PMs (100% Closed, 27% Cancelled) reactivate only through an administrator action with a double-confirmed governance proof: a reason of at least 5 characters, two sequential confirmations within a 5-second tolerance, a whitelisted field set (percentage/status/freeze/audit fields), `ReopenCount` increment and an `[Admin Reactivation]` audit log plus `ReopenedHistory` entry. Reactivation targets are limited to 50% Issued, 55% On Hold for Access (frozen) or 78% Technically Completed.
- PM Complete (100%) and Cancel (27%) require `pmWorkRequests.complete` / `pmWorkRequests.cancel` permissions held only by SiteAdministrator, TeamLeader and SuperAdmin. Completion must originate from 78% with Closed status; cancellation requires a Cancelled status/substatus and an audit-logged cancellation reason.
- Work requests can never change type between PM, FJ and LJ. Long Job stage changes validate against the transition matrix; arbitrary stage overrides require an `lj-override` proof and are limited to `LJ_OVERRIDE_STAGES`, while normal transitions, shortcuts and acceptance-gate actions (78%-81% SAT, Drawing, CIFM) follow the role matrix.
- Feature permission overrides change only by administrators, and hard-locked features can never be unlocked. The API resolves the acting `actorId` against persisted server user records; governance violations return HTTP 403 and do not modify state.

## 87. V37 Resettable Governance Boundary, Collapsible Navigation and Sync Diagnostics

- The web portal sidebar collapses to an icon rail through a header chevron button; the choice persists in `cafm_sidebar_collapsed_v1` local storage. Collapsed mode hides labels, replaces section headers with dividers and keeps hover/ARIA labels per item. Every navigation address has its own distinct icon, and the header shows `Enterprise Edition · <PLATFORM_VERSION>` from `apps/web-portal/lib/platform-version.ts`, which is bumped each platform release independently of the mobile version.
- `POST /api/cafm-state` skips `validateGovernance` while `forceReset` is true: an explicit, confirm-guarded admin seed replacement replaces site state wholesale and is no longer rejected by 78% PM labor/checklist read-only locks. Structural validations (cross-site duplicate WR IDs, schedule/blueprint collisions, locked blueprint frequencies) still apply to resets. Governance rejections log `{ site, actorId, violation, revision }` server-side and return a `details` object with the 403 response.
- The web store records structured debug context on every sync failure in the browser console: site, active person, actor ID, revision, push vs poll, pending work-request IDs and pending fields, plus the server `details`. The red state-sync banner appends `(HTTP <status>, site <site>)` and reset failures report `Reset failed: <reason> (HTTP <status>, site <site>)`.
- Verification uses `npx tsc --noEmit` in shared-schema, mobile-app and web-portal plus `node scripts/build-cloud.cjs`. No mobile code changed in this round, so the mobile version remains V35.

## 88. V38 Live-Data Dashboard

- The web portal Dashboard computes every metric from the live site state (`useCafmStore`) instead of hardcoded values. KPI cards show: Active Work Requests with the PM/FJ/LJ split (via `isActiveAt`), Overdue WRs with the past-margin count (`isOverdueAt`, `isOverMarginAt`), PM On-Time Compliance as the share of PMs due to date completed by their due date (`completionMs` vs `dueMs`, cancelled excluded), and Registered Craftspeople with the covered trade count. Trend badges are removed because no real baseline exists for them.
- An Overdue Spotlight lists the five most urgent overdue WRs (sorted by due date) with type badges and DD-MM-YYYY due/margin dates, linking into Work Requests. A Recent Activity feed shows the six latest audit-log entries across all WRs with actor names; both sections render honest empty states instead of mock content.
- Quick Actions expand to six operations links (Locations, Equipment, Floor Plans, Preventive Maintenance, Scheduler, Fast Jobs). The stale Sample Data panel with hardcoded counts and Firebase-era text is replaced by a Live Site Data summary showing real building/floor/room/equipment/WR counts and describing the revision-based sync backend.
- The dashboard reuses the analytics calculators from `lib/analytics/` through `lib/analytics-engine.ts`; no calculation is duplicated. Verification uses `npx tsc --noEmit` plus `node scripts/build-cloud.cjs`; no mobile code changed, so the mobile version remains V35.

## 89. V39 Year-Agnostic Analytics

- Analytics stops hardcoding 2026: `lib/analytics/core.ts` adds `yearStartMs(now)` and `yearStartIso(now)` UTC calendar-year anchors, re-exported through `lib/analytics-engine.ts`. SLA KPIs (`sla-format.ts`), technician scorecards and YTD capacity (`technician.ts`, with a fixed rounding bug in YTD hours), bad-actor observation days, audit-findings and long-jobs monthly trends, and the SLA breach checkpoints (`buildCheckpoints` uses `now.getUTCFullYear()`) all derive the year from `now`, so the module keeps working in 2027 and beyond.
- `app/analytics/page.tsx` refreshes its `now` timestamp every 60 seconds, so long-lived sessions keep truthful YTD/overdue KPIs, and CSV exports stamp the filename with site and date (`analytics-<tab>-<siteId>-<DD-MM-YYYY>.csv`).
- SlaTab computes the monthly series once and reuses it for both trend and chart; TechniciansTab computes all four scorecard windows in one memo and reuses them for the leaderboard; window labels show the live year. Long Jobs and Audits tab titles use the live year too.
- The DrilldownDrawer closes on Escape; sortable table headers in Assets and Audits tabs carry `aria-pressed`. Verification uses `npx tsc --noEmit` in web-portal plus `node scripts/build-cloud.cjs`; no mobile code changed, so the mobile version remains V35.

## 90. V40 Bundled 02-ESOC S-Building Model

- The example S building for 02-ESOC (Darmstadt) ships as a bundled model: `apps/web-portal/public/bim/02-S_V1.ifc.gz` (25.6MB Revit Reference View export compressed to 5.7MB). Bundled storage is deliberate: Render has no persistent disk, so runtime `.data/bim` uploads would be lost on redeploy, while `public/bim` ships with every build. The gzip ISIZE footer equals the uncompressed size and is verified as in `app/api/bim-models/route.ts`.
- `GET /api/bim-models` lists `02-S_V1` for every site alongside S01-BL-1/S01-BL-2 through the existing bundled-model path; the in-app upload equipment-mark flow keeps working, and PATCH assignments still persist as site overrides via copy-on-write.
- The 3D BIM Viewer now prefers the site-matching model when picking a default: it selects the first catalogue entry whose buildingId starts with the site's `NN-` prefix (e.g. `02-S_V1` for 02-ESOC), falling back to the legacy S01-BL-1 default for sites without a matching model. `?building=` deep links keep overriding the choice.
- Verification uses `npx tsc --noEmit` in web-portal plus `node scripts/build-cloud.cjs`; no mobile code changed, so the mobile version remains V35.

## 91. V41 S Building Darmstadt Showcase

- The 02-S_V1 example building for 02-ESOC (Darmstadt) carries a pre-seeded CAFM showcase via `withSBuildingShowcase` in `lib/sb-building-seed.ts`, mirroring the Snowdon Towers pattern: building record, 8 IFC storeys as floors (Basement through Roof), and the 9 rooms occupied by the flagship assets, plus `bimElementLinks` for every record.
- 12 equipment records bind to the real Revit-placed 3D elements by IfcGlobalId/expressId harvested from `02-S_V1.ifc` (AHU 1/2, Carrier DX condensing unit, Fondital 100/24 water heaters, Grundfos DELTA HCU booster, Lovato Macro E5-SR PRO, ABB System pro E cabinet, copier, kitchen unit, Duravit DuraStyle toilet, Haws emergency tempering skid), each with manufacturer, model, category, trade, installation/warranty dates and BIM metadata (`bimGlobalId`, `bimExpressId`, `bimBuildingId`, `bimCategory`, `bimTypeName`), so all 12 elements light up as linked in the viewer without manual assignment.
- Live Maintenance Status demo variety: 2 overdue fast jobs (AHU 1 filter alarm, kitchen sink leak) show red, 5 open/on-hold FJs (DX service, burner inspection, thermographic board inspection, toilet valve, drench skid test) show amber, a location freeze on Basement pump room -109 shows the DELTA HCU cyan, and PM orders are generated for every showcase asset. The migration is idempotent, runs after `withSnowdonShowcase` on every scope pass and never overwrites existing records; codes are allocated from the first free 10-digit block at or above 21.
- Verification uses `npx tsc --noEmit` in web-portal plus `node scripts/build-cloud.cjs`; no mobile code changed, so the mobile version remains V35.

## 92. V42 Mission Control (Planner View over the Freeze Engine)

- New first-class section `Mission Control` (`/mission-control`, sidebar under Operations with a satellite icon) lets mission planners register mission operations windows in their own language: mission/programme name and reference, event type (LEOP, Launch Window, Critical Pass, Maneuver, Collision Avoidance, Commissioning, Special Event), criticality, ops window, protected zones (building/floor/room multi-select with parent-aware invariants), mission lead and ops remarks. They never see PM/FJ/LJ wiring.
- Planners pick a facility constraint in mission terms: Total lockdown (no facility interventions), Planned work only (quiet PM permitted, no interruptive work) or Coordinate first (work after agreeing timing with the duty FOM). The mapping lives in `lib/mission-control.ts` and is the only place translating between planner language and facility rules (lockdown: PM/FJ/LJ all frozen; planned only: PM allowed, FJ/LJ frozen; coordinate first: all allowed, freeze stays visible for awareness).
- Publishing an event creates or updates a `LocationFreeze` automatically with title `MISSION EVENT: <mission> <event type>` and the constraint's allow flags; the facility team keeps using Location Freezes, dispatch conflict detection, FreezeSafetyGate and PM banners unchanged. Unpublish removes only the linked freeze; status is derived (Published to CAFM / Draft / Facility freeze removed) so manually deleted freezes surface instead of lying. The editor shows a live "What the facility team will see" preview.
- Schema: `MissionEventSchema` in `packages/shared-schema/src/mission-control.ts` (id, siteId, missionRef, missionName, eventType, criticality, start/endDateTime, buildingIds + optional floorIds/roomIds, facilityConstraint, missionLead, remarks, optional freezeId; end-after-start and rooms-need-floors refinements). New granular permission `canManageMissionEvents` in shared schema, route validation, UserAccessMatrix ("Scheduling & Workforce") and presets (TeamLeader and FullAdmin granular via permissionsForPreset); `backfillPermissionKeys` adds the flag to saved roles only where absent, never overriding stored choices.
- Idempotent showcase `withMissionShowcase` in `lib/mission-seed.ts`, wired into the scope pass before `withSBuildingShowcase`: per site three demo events (published Critical LEOP total lockdown now, draft High critical pass next week, published Standard maneuver coordinate-first next month) with two linked freezes, all schema-validated, never overwriting existing records. State carries `missionEvents` (optional, validated by the cafm-state route and scoped per site in `scopeData`).
- Verification uses `npm run build` in `packages/shared-schema` then `npx tsc --noEmit` in shared-schema and web-portal, `node scripts/check-code-health.cjs` and `node scripts/build-cloud.cjs`; no mobile code changed, so the mobile version remains V35.

## 93. V43 Presentation Alert Mute

- The store banners (state sync errors, browser-storage-full warning, legacy backup notice, PM assignment migration notes) can be muted for presentations and demos. Muting is presentation-only: sync retries, error state and in-page action errors are unaffected.
- Each banner carries a "Hide alerts" link. Clicking it sets localStorage key `cafm_alerts_muted_v1` to "1", so the mute survives reloads and deploys. When muted, the sidebar footer shows a discreet gray "System alerts are hidden · Show" link as the single restore point.
- Exposed via the store context (`alertsMuted`, `setAlertsMuted`); the ScopedStoreProvider reads the flag on mount and writes it on every toggle.
- Scope note: banners are hidden, not resolved. The oversized-state HTTP 413 condition (site 02-ESOC after the full IFC room import) persists server-side and still needs the planned state-diet round (size readout in the banner, photo/blob offload, cap decision).
- Verification: `npm run build` in `packages/shared-schema`, `npm run typecheck` in `apps/web-portal`, `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`. No mobile code changed; the mobile version remains V35.
- V42 regression fix: `canManageMissionEvents` is declared `z.boolean().optional()` in the shared schema (Section 92 shipped it as required). The mobile app parses persisted site contexts through `UserAccessProfileSchema`, and every profile saved before V42 failed validation ("expected boolean, received undefined"), breaking the mobile app; optional restores old-data compatibility while admin roles still receive the flag through `backfillPermissionKeys`. `resolveEffectivePermissions` and the backfill were hardened for the optional type (`result[key] || !!role.permissions[key]`, explicit addition records).
- The alert-mute additions to `lib/cafm-store.tsx` are compacted to keep the file at 597 lines, inside the 600-line cap for files outside the legacy baseline.

## 94. V44 Database Split Stage A (Per-Site, Per-Collection Postgres Storage)

- The server stops storing the whole multi-site dataset in one giant JSON row (`cafm_state`, id=`default`, 32 MB cap root cause of the 02-ESOC HTTP 413). New layout in the existing Supabase Postgres: table `cafm_blocks` holds one row per site and per top-level state collection (`site_id`, `kind`, `payload` jsonb, primary key `(site_id, kind)`), and `cafm_site_revision` holds one row per site with its integer revision. Both enable RLS with no policies, so only the service-role key can touch them. Migration SQL ships as `scripts/supabase-v44-blocks.sql` (run once in the Supabase SQL editor; idempotent).
- Postgres function `cafm_save_state(p_site_id, p_expected_revision, p_new_revision, p_blocks)` replaces the blob PATCH as the sole write path: revision check under an advisory lock, block replacement and revision bump in one transaction. A stale or concurrent writer gets SQLSTATE 40001, which PostgREST surfaces as 409 so the route answers with the same reload-and-resolve conflict as before (no lost-update window between read and write), and `cafm_migrate_v44()` explodes the legacy blob into the new rows once, guarded by an advisory lock and block-existence check; the legacy table stays untouched as backup.
- `app/api/cafm-state/route.ts` swap only: `loadSupabaseDatabase` reads all revision and block rows and assembles the same multi-site Database object (validated through the unchanged `databaseSchema`), the save path calls the RPC, and the confusable-blob version-uuid check is gone because the revision check is now atomic inside Postgres. If the V44 SQL has not been run yet, the route fails fast with a clear message naming `scripts/supabase-v44-blocks.sql`.
- The HTTP API contract is byte-identical (GET envelope, POST whole-site with revision, 409 errors), so the web store and the mobile app need no change; mobile version stays V35. Disk/temporary backends are untouched.
- A GET response header `X-CAFM-State-Bytes` now reports the serialized size of the site state, giving the planned state-diet round a measurement without extra tooling.
- Verification: run `scripts/supabase-v44-blocks.sql` in the Supabase SQL editor, then `npm run build` in `packages/shared-schema` (unchanged, for safety), `npm run typecheck` in `apps/web-portal`, `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`. After deploy, confirm `X-CAFM-Storage: supabase` and a normal sync; the first load runs `cafm_migrate_v44` automatically.
- Stage B (next round, not in V44): the client tracks dirty collections and sends only those, eliminating the 32 MB request body for good; later Stage C adds per-record rows and row-level security.

## 95. V45 Collapsed PM Closure Acceptance + Technical Audits Checklist-Findings Filter

- Problem: closing a PM with an incomplete checklist (equipment broken, checklist honestly left blank, confirmed through the existing blank-checklist warning) at 50/55 -> 78% and then to 100% within one sync window arrives at the server collapsed as a single 50/55 -> 100 jump, which governance rejected with 403 "PM ... must be technically completed before closure". The client-side "Checklist incomplete · N" signal, the `ChecklistIncompleteOverride` record and the "with incomplete checklist override (N steps)" audit-log suffix already exist (78% step); only the server refused to reconcile the intermediate step.
- `lib/wr-governance.ts`: `hasCollapsedPmClosure(old, next)` proves the honest two-step sequence from the WR's own appended Activity log entries (kind "log", a "WR status changed from {50|55}% to 78%" entry followed later by a "WR status changed from 78% to 100%" entry). The closure rule now accepts 50/55 -> 100 with status "Closed" when that proof exists; direct jumps without logged intermediate steps are still rejected, and the `pmWorkRequests.complete` permission gate is unchanged. Applies to any collapsed legitimate close, not only checklist-override closes.
- Technical Audits (`app/technical-audits/page.tsx`): new "Checklist Findings" multi-select filter next to WR Types and Trades, applied to the inspector's request pool, queue and QR spot-check lists: "Checklist incomplete" (any required step unanswered), "Checklist fully filled" (PM with steps, none incomplete), "Unfavourable answers" (uses `getUnfavourableStepCount`) and "Follow-up FJ present" (uses `getFollowUpFJsForPM`); several picks combine with OR. Unset = no filtering, preserving the 5% quota selection logic.
- Verification: `npm run typecheck` in `apps/web-portal`, `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`. No mobile code changed; the mobile version remains V35.

## 96. V46 QA Audits on Closed PMs, Findings Chips, Visible-Count Indicators

- Problem 1: selecting a closed (100%) PM for QA audit wrote QA metadata, but governance's terminal rule rejected any change to a closed PM with 403 "PM ... is terminal and may only be reactivated by an administrator", so Technical Audits could never audit closed PMs. Per the V46 rule, closed (100%) PM/FJ WRs are the only auditable ones; 78% (technically completed) WRs are no longer selectable.
- `lib/qa-audits.ts`: `selectAudit` now requires `Percentage === 100` (message: "only closed (100%), unselected PM or FJ work requests can be selected"), `selectRandomAudits` builds both the eligible cohort and the pick pool from 100% WRs only, and `swapAudit` replacement candidates are 100% only.
- `lib/wr-governance.ts`: the terminal-PM rule (100/27) now accepts two V46 QA paths before demanding an administrator reactivation proof, both only for old.Percentage === 100: (1) `isPmQaMetadataChange`: every stage field (Percentage, WorkRequestStatus, WorkRequestSubstatus, ClosedAt, IsFrozen, FreezeReason) deep-equal and all remaining changed keys within a QA allowlist (QA_* fields, AuditInspectionStatus, qaStagedVerdict, qaReinspectionCount, qaTeamLeaderChallenges, FollowUpFJIds, Activity, UpdatedAt) via `keysEqualOutside`; (2) `isPmQaFailedReopen`: exactly the qaVerdict Fail reopen shape (Percentage 50, status "Issued", substatus "Re-opened (50% - QA Failed)", QA_AuditStatus "QA_Failed_ActionRequired", appended log "QA Inspection FAILED by ... WR automatically Re-opened and set to 50%."). All other changes to a closed/cancelled PM still require the admin reactivation proof; the 27% (cancelled) path is untouched.
- Technical Audits page (`app/technical-audits/page.tsx`): pool ("completed") and QR spot-check lists are 100%-only; new "Findings" column renders per-row chips from `lib/wr-signals.ts` helpers: amber "Checklist incomplete · N" (`getChecklistProgress`), rose "Unfavourable · N" (`getUnfavourableStepCount`), indigo "Follow-Up FJ ×N" (PM only, `getFollowUpFJsForPM`), em dash when clean; the chip text also feeds the column filter/sort. Styled action buttons: emerald primary "✚ Add selected to QA Audit (N)" and rose-outline "✕ Unselect / Remove Selected from Queue (N)".
- Visible-count indicators across overviews: `OverviewTable` (`components/common/TableColumns.tsx`) shows a light slate-400 "N shown (of M)" caption above the table, reflecting both client filters and its own column filters (covers Technical Audits, Equipment Registry, Mission Control, Location Freezes/Hierarchy, Craftperson Shift Workspace, Work Request Labor, QA Rework Monitor). `WorkRequestsFilterBar` (`components/modules/work-requests/WorkRequestsFilterBar.tsx`) shows the same light count from `filteredRequests`/`siteRequests` next to the Data Grid/Card View/Reset buttons on the PM, FJ, LJ and Work Requests queues.
- Verification: `npm run typecheck` in `apps/web-portal`, `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`. No mobile code changed; mobile version stays V35.

## 97. V47 Stage B Delta Sync (Client Sends Only Changed Collections)

- Problem: every POST /api/cafm-state carried the whole site state. Stage A (Section 94) moved storage into per-collection Supabase rows, but the wire still sent the full state on every push (1.28 MB for 02-ESOC, up to the 32 MB ceiling when a large room/BIM import ballooned the state). The client already tracked dirty WR IDs and changed top-level fields, yet push requests re-sent everything.
- New shared module `lib/sync-delta.ts` (pure, dependency-free): `buildSyncDelta(base, next)` diffs the acknowledged server state against the outgoing local state (changed/new WR records by WR_ID, deleted WR IDs, and every other changed top-level key sent whole: arrays, objects and scalars alike) and `applySyncDelta(base, delta)` merges that onto the stored state (deletions first, upserts by WR_ID keep stored order, untouched WR records keep their stored form). Server-side round-trip verified before shipping: a 1-edit session on a 225-WR state yields a 576-byte delta vs a 22 KB full state, and apply(build(base, next)) equals next on every top-level key, including the empty-delta no-op and deletion/addition reconciliation.
- Wire protocol, backward compatible: POST accepts either the legacy full-state envelope ({ revision, state, forceReset?, governanceProof? }) or the new delta envelope ({ revision, delta: { workRequests, deletedWrIds, collections }, governanceProof? }). A delta for a site with no stored state is 409 (one full upload first); forceReset keeps requiring a full state. Unchanged clients (mobile V35, PeopleDirectory and OnboardingQueue full-state writers) keep working untouched.
- `app/api/cafm-state/route.ts`: the backend load moved ahead of payload resolution; a delta is applied onto the stored site state and the merged state then runs through the exact same pipeline (strict stateSchema validation, feature-permission lock check, sanitizeStateForSite, site validation, revision check, duplicate/collision guards, mergeNewerWorkRequests, governance twice, cafm_save_state), so governance, conflict and multi-site semantics are unchanged. POST responses gained `X-CAFM-Upload-Bytes` (request payload size) for observability, next to GET's `X-CAFM-State-Bytes`.
- `lib/cafm-store.tsx`: the periodic push and `commitSnapshot` (imports, QA actions) now build their POST body with `buildSyncDelta(acknowledged server state, outgoing state)` instead of the full state, falling back to a full upload before the first acknowledgment or on forceReset. Diffing is based on the acknowledged snapshot (not only the dirty sets) so migrations and normalizations are captured too; the 409 path is unchanged because the client refresh-merges and rebuilds the delta against the new base on the next attempt.
- Code health: `useActiveUserPermissions` moved to new `lib/active-user-permissions.ts` and re-exported from cafm-store (none of its 37 callers change), keeping `lib/cafm-store.tsx` under the 600-line guardrail that `scripts/check-code-health.cjs` enforces on every cloud build; route.ts lands at 596 lines.
- Verification: `npm run typecheck` in apps/web-portal, `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`. After deploy: an empty-delta POST must return revision+1, a stale-revision delta 409, and browser devtools should show ordinary push bodies of a few KB instead of the full state size. No mobile code changed; mobile stays V35.

## 98. V48 Stage C Conditional GET (Idle Polls Stop Re-Downloading the State)

- Problem: Stage B (Section 97) shrank the upload side, but every client still downloaded the full site state on each 2.5 s poll and before each push (~1.36 MB raw, ~69 kB compressed, ~1.3 s per request observed live), regardless of whether anything changed.
- Wire protocol, backward compatible: GET accepts an optional `X-CAFM-Revision` header. When the offered revision equals the stored revision, the server replies with a tiny envelope `{ revision, state: null, unchanged: true }` plus `X-CAFM-Unchanged: 1` (observed: ~50 bytes before compression); any other GET, including every client without the header (mobile V35, OnboardingQueue, PeopleDirectory), is unchanged. `X-CAFM-Revision` was added to the CORS allowed headers.
- `lib/cafm-state-request.ts`: `stateRequest` gained an optional `knownRevision` parameter (sent as the header on GET) and returns `unchanged` alongside `revision`/`state`; response validation is otherwise identical.
- `lib/cafm-store.tsx`: the three sync GETs (reconnect, pre-push latest check, idle poll) offer `revision.current` when `knownRevision` is set; the first hydration GET stays full so a page load always lands a complete state. An `unchanged` answer short-circuits every existing path naturally: revision equality already made the client skip re-normalization and re-render, and the reconnect branch now preserves the previous acknowledgment instead of blanking it (which would have forced one extra full-state upload after a reconnect). The 409-conflict and merge paths are unchanged: a differing revision always returns the full state.
- `app/api/cafm-state/route.ts` (recorded in `scripts/check-code-health.cjs` LEGACY_BASELINES at 605 lines, growth limit 665): the GET handler loads storage, then answers the unchanged envelope when the offered revision matches; the full response (cross-site PMS/blueprint watermark injection, X-CAFM-State-Bytes) is untouched. The watermark injection is revision-consistent: injections from other sites' revisions are equally ignored by unchanged and full poll paths.
- Safety reasoning: unchanged is returned only when header revision = stored revision, and the client stores a revision only after receiving the matching full state, so a compressed tab can never be told "unchanged" about a state it never fetched; local unsynced edits are pushed as Stage B deltas regardless.
- Verification: `npm run typecheck` in apps/web-portal, `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`. After deploy: a GET with X-CAFM-Revision equal to the current revision must return X-CAFM-Unchanged: 1 with a ~50-byte body, a stale one the full state, and idle browser polls in devtools should shrink from ~69 kB to sub-kilobyte sizes. No mobile code changed; mobile stays V35.

## 99. V49 Database Stage C1 (Work Requests as Real Postgres Rows)

- Problem: V44 (Section 94) split the single blob into per-collection rows, but each collection, notably workRequests (277 heterogeneous records, ~100 distinct keys), still lived as one opaque jsonb payload. There was no classical one-row-per-record shape to browse, sort, filter or index in Postgres.
- `scripts/supabase-v49-wr-tables.sql` (production migration, pasted once into the Supabase SQL editor, idempotent, single transaction = atomic cutover): renames `cafm_blocks` to `cafm_blocks_store`; creates typed record tables `work_requests` and `deleted_work_requests` (60 columns: site_id, seq array order, primary key (site_id, wr_id), 56 extracted typed columns covering type/status/substatus/percentage, location, trade, dates, requestor, costs, SLA-adjacent, QA, PM, freeze and audit fields, plus `data` jsonb holding the complete record as the load-side source of truth; helper `cafm_wr_row()` is the single extraction definition; RLS on with no policies); moves existing blob payloads into rows (`jsonb_array_elements ... with ordinality` preserves array order); removes the two blob kinds; `cafm_v49_backup` snapshots the pre-migration state permanently as the emergency-rollback source (RLS-blocked).
- Compatibility: a `security_invoker` view named `cafm_blocks` (store rows plus `jsonb_agg` of record rows, driven by `cafm_site_revision` so every site always emits both WR keys, `[]` when a site has none) serves the identical `{site_id, kind, payload}` rows PostgREST always served. Zero application code changed: route.ts load, POST merge, `cafm_save_state` call shape, mobile V35, V47 delta sync and V48 conditional GET all keep working untouched.
- `cafm_save_state` replaced with the same signature and contract (advisory lock, expected-revision check, SQLSTATE 40001 conflict, full-site replacement, revision bump): writes the two WR kinds as record rows via `cafm_wr_store_rows` / `cafm_dwr_store_rows`, all other kinds to `cafm_blocks_store`. Duplicate WR_IDs within a site now fail the save loudly (primary-key violation) instead of being silently stored; upstream governance and sanitize layers prevent duplicates anyway.
- `cafm_migrate_v44` re-pointed at the store + record tables for fresh installs; the legacy blob path is unchanged.
- Offline verification on real production data (277 WRs, 1.37 MB state, run on a local PostgreSQL 16 with the live data seeded): the view reproduces the pre-migration state exactly (jsonb equality true, byte-identical sizes); exhaustive audit that every typed column of every row equals its record field: 0 mismatches; save roundtrips (identical re-save, edit + append + delete + collection touch, sparse minimal records) all correct; stale revision still raises 40001; the migration file ran three times with zero data change; a fresh site with empty workRequests emits `workRequests: []` / `deletedWorkRequests: []` from the view.
- Browser experience: the Supabase Table Editor now shows `work_requests` as a classical 277-row table with sortable columns, and the SQL editor can query typed columns directly without `jsonb_array_elements`. Emergency rollback notes are at the bottom of the migration file.
- Production hardening (20-11-2026 post-mortem): this project manages grants explicitly (no Supabase default privileges, V45-era posture), so the freshly created record tables lacked SELECT for service_role; because the cafm_blocks view is a security_invoker view, every API read failed instantly (permission denied, surfaced as the red HTTP 500 state-sync banner; writes were never affected). Fixed with `grant select on public.work_requests, public.deleted_work_requests to service_role;` after reproducing the exact failure and the fix in a local PostgREST replica; the grant is now baked into the migration file. Live verification after the fix: full GET 200 (1,405,007 bytes, revision 18, 277 WRs, 45 collections, X-CAFM-Storage: supabase) and conditional GET unchanged: 1. No data loss (revision stayed 18 throughout, meaning no save landed during the outage; edits made in that window must be re-done manually).
- Verification: no TS changed, so no typecheck/build dependency exists for the database change itself; run `scripts/supabase-v49-wr-tables.sql` in the Supabase SQL editor and eyeball its built-in verification (counts, `state_identical = t`, 25-row sample). `PLATFORM_VERSION` bumped to V49 for the sidebar (Section numbering: 99 = V49). No mobile code changed; mobile stays V35.

## 100. V50 Database Stage C2 (Equipment and Rooms as Real Postgres Rows)

- Problem: Stage C1 (Section 99) turned work requests into typed rows, but equipment (75 records, ~27 live keys, schema-defined optional fields beyond that) and rooms (46 records) still lived as one opaque jsonb payload row each in cafm_blocks_store; the Equipment Registry and Location Hierarchy had no classical browse/sort/filter shape and the only lookup indexes were none.
- `scripts/supabase-v50-eq-rooms-tables.sql` (production migration, pasted once into the Supabase SQL editor, idempotent, single transaction = atomic cutover, prerequisite: Section 99 applied): creates typed record tables `equipment` (43 columns: site_id, seq, PK (site_id, equipment_code), `data` jsonb complete record as the load-side source of truth, 39 extracted typed columns covering identity/name/category/hierarchy/status/criticality/manufacturer/model/serial/dimensions/weights/trade/parent/location/dates/dimensions/standards/specs/Activity log/Documents/BIM expressID+GlobalId/audit fields; 8 secondary indexes: site+seq, site+status, site+bl_id+room_code, site+trade, site+category, site+criticality, site+parent code for child drill-downs, site+bim_express_id for web-ifc element lookups) and `rooms` (16 columns: site_id, seq, PK (site_id, room_code), `data` jsonb, name/category/usage/department/cost center/net area/building/level/GeoJSON polygon/polygon source/desk-reservable/active flags; indexes site+seq, site+bl_id+level_name, site+is_active); RLS on with no policies; extraction defined once in `cafm_eq_row()` / `cafm_room_row()` (jsonb_typeof guards on object/array columns so sparse records can never crash a save); `cafm_eq_store_rows` / `cafm_room_store_rows` insert helpers; one-time data move with `with ordinality` order preservation, then the blob kinds are deleted; `cafm_v50_backup` snapshots the pre-migration equipment/rooms store rows permanently as the emergency-rollback source (RLS-blocked, 2 rows).
- Compatibility: the security_invoker view `cafm_blocks` is replaced with a five-part union (store rows + jsonb_agg of work_requests, deleted_work_requests, equipment, rooms, all record kinds driven by cafm_site_revision so every known site always emits them, `[]` when empty) serving the identical `{site_id, kind, payload}` rows; zero application code changed (route.ts, V47 delta sync, V48 conditional GET, mobile V35 all untouched, no typecheck dependency). `cafm_save_state` keeps its exact signature and contract and now writes four record kinds; duplicate EquipmentCodes/RoomCodes within one save fail loudly (PK violation, transaction rolled back), matching the V49 duplicate-WR semantics. `cafm_migrate_v44` re-pointed at the store + all four record tables for fresh installs. The explicit service_role grant block (Section 99's hard lesson) covers the two new tables from day one, so no repeat of the 20-11-2026 read outage: `grant select on public.equipment, public.rooms to service_role` runs inside the migration itself.
- Offline verification on real production data (revision 21, 307 WRs / 75 equipment / 46 rooms, local PostgreSQL 16.4 + real PostgREST 12.2.3 with Supabase-style roles authenticator/service_role and NO default privileges, the production grant posture): the view reproduces the pre-migration state byte-identically (sha-256 of all 45 kind payloads identical before, after, and after an identical re-save, 7 saves total including a full restore); exhaustive typed-column audit 0 mismatches on both tables (each stored row equals its own re-extraction); save roundtrips all correct (edit + append + delete on both record kinds in one save with a store-kind touch, sparse minimal records `{"EquipmentCode":"SPARSE-1"}`-style, empty `[]` collections, fresh-site edge emitting all 4 record kinds); stale revision still raises 40001; duplicate EquipmentCode save fails loudly with data unchanged; the file ran twice more after cutover with zero data change.
- PostgREST end-to-end before shipping this time: full state read through PostgREST as service_role returns all 45 kinds with equipment 75 / rooms 46 / workRequests 307 elements, and an RPC cafm_save_state call returns revision+1, replicating the production wire path exactly. The V49 incident scenario was deliberately reproduced first (revoking the equipment/rooms grants gives an instant 401 `permission denied for table equipment`, 17 ms), then the in-file grant block was confirmed to prevent it. Two replica-build lessons became durable: the store/revision tables keep their V44-era grants through the V49 rename (a hand-seeded replica without them fails on cafm_blocks_store), and Supabase's service_role is BYPASSRLS, which is what makes RLS-on-without-policies record tables readable by the server at all (a replica role without bypassrls returns empty payloads, not errors).
- Verification: no TS logic changed (only PLATFORM_VERSION), so `npm run typecheck` in apps/web-portal is a formality; run `scripts/supabase-v50-eq-rooms-tables.sql` in the Supabase SQL editor and eyeball its built-in verification (counts, `state_identical = t` vs cafm_v50_backup, kind census 45/45, 25-row samples of both tables), then `notify pgrst, 'reload schema';` as harmless insurance. `PLATFORM_VERSION` bumped to V50 for the sidebar (Section numbering: 100 = V50). No mobile code changed; mobile stays V35.

## 101. V51 Database Stage C3 (Buildings, Floors and Desks as Real Postgres Rows)

- Problem: Stage C2 (Section 100) moved equipment and rooms to typed rows, but the location trio still lived as opaque whole-collection jsonb rows in cafm_blocks_store: buildings (5 records), floors (31 records, NOT identifiable by FloorNumber alone, duplicate numbers per building; LevelName is the true identity, unique per building) and desks (0 live records, the CAD-extracted desk layer with no indexable geometry columns); the spatial hierarchy had no relational browse shape, so cross-entity paths like "room → floor → building" required scoped JSON parsing on every question.
- `scripts/supabase-v51-location-tables.sql` (production migration, pasted once into the Supabase SQL editor, idempotent, single transaction = atomic cutover, prerequisite: Sections 99+100 applied): creates typed record tables `buildings` (12 columns: site_id, seq, PK (site_id, bl_id), `data` jsonb complete record as the load-side source of truth, name/address/gps latitude/longitude/elevation meters/is_active/created_at/updated_at extracted; indexes site+seq, site+is_active), `floors` (10 columns: site_id, seq, PK (site_id, bl_id, level_name) since FloorNumber is a display/ordering value only, `data` jsonb, floor_number/gross area/floor plan url/format/is_active; indexes site+seq, site+bl_id) and `desks` (14 columns: site_id, seq, PK (site_id, desk_id) using the CAD extractor's id, `data` jsonb, name/deskType/building/level/room/centerX/centerY/widthM/heightM/isPermanent; indexes site+seq, site+room_code, site+bl_id); RLS on with no policies; extraction defined once in `cafm_building_row()` / `cafm_floor_row()` / `cafm_desk_row()` with the same jsonb_typeof guards convention for sparse records; `cafm_building_store_rows` / `cafm_floor_store_rows` / `cafm_desk_store_rows` insert helpers; one-time data move with `with ordinality` order preservation, then the blob kinds are deleted; `cafm_v51_backup` snapshots the pre-migration buildings/floors/desks store rows permanently as the emergency-rollback source (RLS-blocked, 3 rows).
- Compatibility: the security_invoker view `cafm_blocks` becomes an eight-part union (store rows + jsonb_agg of work_requests, deleted_work_requests, equipment, rooms, buildings, floors, desks, all seven record kinds driven by cafm_site_revision so every known site always emits them, `[]` when empty) still serving the identical `{site_id, kind, payload}` rows; zero application code changed (route.ts, V47 delta sync, V48 conditional GET, mobile V35 untouched). `cafm_save_state` keeps its exact signature and contract and now writes seven record kinds; duplicate bl_id or (bl_id, LevelName) pairs within one save fail loudly (PK violation, transaction rolled back). `cafm_migrate_v44` re-pointed at the store + all seven record tables for fresh installs. The explicit service_role grant block covers the three new tables from day one: `grant select on public.buildings, public.floors, public.desks to service_role` runs inside the migration itself, so no repeat of the 20-11-2026 read outage is possible.
- Offline verification on real production data (revision 24, local PostgreSQL 16.4 + real PostgREST 12.2.3 with Supabase-style roles authenticator/service_role BYPASSRLS and NO default privileges, fresh replica replaying V49 then V50 then V51): sha-256 of all 45 kind payloads identical before migration, after migration, after an identical re-save, and across 8 saves total including the mutation set (building rename, floor append, first-ever desk append proving the desk record shape, floor delete back to [], store-kind touch) and a full three-kind restore from cafm_v51_backup; exhaustive typed-column audit 0 mismatches on all three tables (each stored row equals its own re-extraction, composite equality); sparse minimal records survive saves with all optional columns NULL; empty desks emits `[]`; a fresh empty site emits all 7 record kind rows; stale revision raises 40001 (SQLSTATE confirmed by exception capture); duplicate bl_id and duplicate (bl_id, LevelName) saves fail loudly with all 45 kinds unchanged and revision untouched; idempotent: the whole file ran clean twice more after cutover. PostgREST wire-tested: full 45-kind read as service_role HTTP 200, RPC cafm_save_state round-trip over the wire byte-identical, and the V49 incident scenario reproduced exactly (revoke → instant 401 `permission denied for table buildings` in 12 ms → re-grant → 200), confirming the in-file grant block prevents it.
- Verification: no TS logic changed (only PLATFORM_VERSION), so `npm run typecheck` in apps/web-portal is a formality; run `scripts/supabase-v51-location-tables.sql` in the Supabase SQL editor and eyeball its built-in verification (counts buildings 5 / floors 31 / desks 0 / store 38 / backup 3, `state_identical = t` vs cafm_v51_backup, kind census 45/45, spatial hierarchy samples, and the rooms × floors × buildings relational join demo), then `notify pgrst, 'reload schema';` as harmless insurance. `PLATFORM_VERSION` bumped to V51 for the sidebar (Section numbering: 101 = V51). No mobile code changed; mobile stays V35.

## 102. V52 Locations Workbench (Tabbed Locations, Split-Screen Details, Location Editing)

- Problem: the /locations page (LocationHierarchyManager, V1-era demo scaffold) was a single stacked column: a cascading picker, three plain tables, a hard-coded "Room Details" box and decorative Edit/Delete/Add buttons wired to nothing; no location could actually be created, edited or deactivated anywhere in the portal, and the CAD picker duplicated navigation.
- Rebuilt as the Locations Workbench (no database change; buildings/floors/rooms rows from Stage C3 stand behind it):
  - `components/modules/locations/LocationsWorkbench.tsx`: Buildings | Floors | Rooms tabs with live counts; 50/50 split screen (stacks below lg), left the familiar OverviewTable (resizable/sortable/filterable columns, per-tab preference keys reused), right the details panel; selecting a row also syncs the app-wide cascading selection (useApp selectedBuilding/Floor/Room) so every other page follows the context; inactive rows render dimmed.
  - `components/modules/locations/LocationDetails.tsx`: rich read views: building panel (bl_id, name, address, GPS or "Not set", total gross area, created/updated stamps, stats tiles floors/rooms/equipment/open WRs, floor and room chips that jump to the other tabs), floor panel (parents, floor number, gross area, net area of its rooms, plan link or "None yet", rooms chips, embedded CadUpload for DXF extraction), room panel (breadcrumb chips, category/usage/department/cost center/net area/polygon source ("Extracted from CAD" for CAD plans)/desk-reservable, equipment list with codes, desks list, stats tiles); guarded actions per panel: Edit, Activate/Deactivate, Delete.
  - `components/modules/locations/LocationEditor.tsx`: modal editor for create+edit of all three kinds with client-side validation mirroring the schemas (Name/Address/RoomCode required, FloorNumber whole number incl. negatives like the S-building basement floors, areas non-negative, plan URL http(s), GPS ±90/±180, bl_id unique per site, LevelName unique per building, RoomCode unique per floor); identity fields (bl_id, LevelName, RoomCode) are disabled on edit with an inline explanation: equipment, desks, PM schedules and work requests reference them (renames stay create-new + deactivate-old to keep the server's referential checks green).
  - `lib/locations.ts`: pure helpers (building/floor/room stats with open-WR counts, GPS formatting, deletion blockers that mirror every referencing collection including both casing variants of PM schedule targets via pmTargetType, form validation, number coercion).
- Safety rules: Delete is only enabled when nothing references the location; the disabled button carries a "Why is delete disabled?" popover listing every blocker (floors/rooms/equipment/desks/PM schedules/WRs) and points at Deactivate instead; deletion requires a confirm dialog. Deactivation is the supported way to retire a location without breaking references. All writes go through the standard setData pipeline, so the V47 Stage B delta sync pushes only the changed collection and the V48 conditional GET keeps idle polls tiny. Editing is permission-gated on the existing `locations.write` RBAC permission (SuperAdmin + SiteAdministrator hold it); readers see the same details without action buttons.
- Replaced: `components/modules/LocationHierarchyManager.tsx` deleted (git history keeps it), `app/locations/page.tsx` now renders the workbench; LocationEquipmentPickerGroup and CadUpload are untouched and reused elsewhere.
- Verification: `npm run typecheck` in apps/web-portal, `node scripts/check-code-health.cjs` (new files well under the 600-line cap), `node scripts/build-cloud.cjs`; then: open /locations, switch tabs, click rows (details fill the right half, chips jump between tabs), edit a building's Name/Address/GPS, add a floor to it and a room on that floor, deactivate the room (list dims it), try Delete on a referenced location (popover explains, button disabled), then edit something unreferenced to confirm delete. Refresh: edits persist through the normal sync. `PLATFORM_VERSION` bumped to V52 (Section numbering: 102 = V52). No mobile code changed; mobile stays V35.

## 103. V53 Location Renames with Reference Cascade

- Problem: V52 shipped identity fields (bl_id, LevelName, RoomCode) locked on edit with "create a new location and deactivate the old one" as the rename story. That is unworkable for real operations: a misnamed floor or a recoded building cannot be fixed without recreating the hierarchy, and the human codes remain the working identity everywhere (reports, exports, mobile), so surrogate internal IDs were rejected (DB PK restructure + payload rewrites + forced mobile bump for no user-visible gain). Instead the rename itself became safe: renaming a location now rewrites every stored reference in one atomic save.
- New `lib/location-rename.ts` (pure module, no React): `formRenameRequest` detects a rename in an editor submit (edit mode + identity change, parents unchanged), `locationRenameImpact` counts affected records per collection, `applyLocationRename` performs the rewrites. Covered references (field spellings verified against the shared schemas): floors (bl_id), rooms (bl_id, LevelName), desks (bl_id, LevelName, RoomCode), equipment (bl_id, LevelName, RoomCode; `bimBuildingId` is a BIM model id, deliberately untouched), work requests + deleted work requests (bl_id, LevelName, RoomCode ONLY: no other field is touched so WR governance deep-equality of the rest holds), PM schedules + suppressed PM occurrences (bl_id, both LevelName/levelName and RoomCode/roomCode spellings preserved), location freezes (buildingId/buildingIds, floorId/floorIds, roomId/roomIds), mission events (buildingIds/floorIds/roomIds), equipment inspection sheets (buildingId + roomId so they keep matching their equipment), BIM element links (`buildingId:ifcGlobalId` keys rebuilt).
- Scoping rules: every match is site-scoped; freezes and mission events are only rewritten for their floor/room ids when the entry is scoped to exactly the renamed building (a shared "Level 0" across buildingIds arrays is ambiguous; multi-building entries keep their old ids, documented limitation, server only enforces the site scope on freezes anyway). Parent moves (floor to another building, room to another floor) are NOT renames and stay locked in the editor with their own note; create the location under the new parent instead.
- Governance (one server-side change): terminal PMs (100% closed, 27% cancelled) demand deep-equality or a full admin reactivation proof; `isPmLocationKeyChange` in `lib/wr-governance.ts` accepts a pure location-key rewrite on a terminal PM: stage/status/freeze fields must be deep-equal and every other field must be deep-equal except bl_id/LevelName/RoomCode/UpdatedAt/updatedAt (same key whitelisting pattern as the V46 QA metadata path; the two timestamp keys are the store's automatic `stampChangedWorkRequests` stamps - see the post-release fixes below). A rename cannot smuggle a stage or status change. The 78% labor/checklist lock and the LJ stage rules are unaffected (location keys are not in those field sets).
- UI: LocationEditor unlocks the identity input on edit with the rename note, parent selects keep their lock note, and a live amber impact preview shows the cascade counts ("Rename B1 → B2 ... 12 floors, 46 rooms, 75 equipment, 325 work requests") before saving; the workbench confirms the rename with a dialog summarizing the impact, applies the record change and the cascade inside a single setData, and re-selects the renamed identity (selection keys and the app-wide selectedBuilding/Floor/Room follow). Edit-mode uniqueness uses the same one-level rules as creation with the edited record excluded (overlapping rename to an existing code is blocked client-side; the server's PKs remain the backstop).
- Known limitation (accepted): a rename while another device holds pending offline edits can collide in the usual revision/delta way; a renamed floor with open offline work on the old key re-syncs from the server state. Multi-building freezes/mission events keep old level ids (above).
- Server validation is unchanged: `validateSite` re-proves every schedule against the renamed buildings/floors/rooms rows, architecture identical to V52 (full-collection replacement per kind at the V49-V51 typed-table layer makes PK changes plain row swaps, so no DB migration is needed).
- Verification: `npm run typecheck` in apps/web-portal, `node scripts/check-code-health.cjs` (location-rename.ts under the 600-line cap), `node scripts/build-cloud.cjs`; then on /locations: rename an unreferenced building (impact says no other records), rename a heavily referenced location (impact lists counts, confirm, everything follows: work requests, Equipment Registry, PM schedules open), verify a terminal PM WR keeps its history and the save is accepted, rename a floor with a PM schedule on it, rename a room with equipment, then rename something to an existing code (blocked with a clear error). Refresh: everything persists. `PLATFORM_VERSION` bumped to V53 (Section numbering: 103 = V53). No DB migration; no mobile code changed, mobile stays V35.
- Section 103 post-release fixes (V53.1, same section): (1) `pmTargetMap` in `lib/location-rename.ts` used an unguarded `else` so a building rename overwrote PM schedule `roomCode`/`RoomCode` with the empty string (server zod "too_small: roomCode" rejected the whole atomic save; no data ever lost); fixed to `else if (request.kind === "floor")`. (2) Live 403 "PM ... is terminal" on every code rename: the store's setData pipeline (`stampChangedWorkRequests` in `lib/state-merge.ts`) stamps `UpdatedAt`/`updatedAt` on every changed WR, and the cascade rewrite of a terminal PM therefore always differed from the server copy in two extra keys that the `isPmLocationKeyChange` whitelist did not allow, so every rename on a site holding closed/cancelled PMs was rejected atomically ("PM 2026000001 is terminal..."); the whitelist now also contains UpdatedAt/updatedAt, mirroring the V46 QA metadata whitelist which always allowed exactly these stamps. Name-only changes (no WR touched) never failed, which is what localized the bug. Durable lesson: any new governance whitelist must be tested against the store's automatic timestamp stamps, because every WR-touching edit arrives with them; a failing push wedges the browser's pending queue (atomic delta rejection blocks all later saves from that session until the local cache is cleared, e.g. DevTools localStorage.clear()).

## 104. V54 Stuck-Change Guard: Pause and Discard Unsavable Local Edits

- Problem: pushes are atomic deltas. When ONE record in the pending queue is unacceptable (a governance 403 such as a forbidden edit on a terminal PM, a schema rejection, an admin-only lock, or a deterministic merge conflict "changed elsewhere / require conflict resolution" where the local edit, the acknowledged baseline and the newer server copy disagree), the whole push is rejected, the client keeps the unsaved edit in localStorage and re-pushes every 2.5 s poll forever. Every LATER edit from that browser joins the same rejected delta, so the session silently goes fully read-only against the server, the banner returns after each page load, and the only manual remedy was a DevTools local-storage clear. This wedge hit three times during V53 testing (empty-roomCode bug cascade, terminal-PM timestamp-stamp rejections, and a stale local WR meeting the renames pushed by the same session).
- Failure classification (`lib/stuck-change.ts`, `permanentPushFailure`): StateRequestError with HTTP 400/401/403/422 (the server examined the payload and refused it, so retrying is pointless), or an Error whose message matches the deterministic state-merge conflict throws (`require conflict resolution`, `changed elsewhere`). Kept OUT of the classification: 409 revision races and 503 (already auto-retried through the reconnect path) and network/timeout failures, which are transient by design. The later one-off HTTP 500 (transient Supabase/Render blip, verified benign by a byte-identical full-state re-save returning 200) also stays in the retry loop, correctly so: it healed itself on the next poll.
- Store wiring (`lib/cafm-store.tsx`): when a push-phase failure is classified permanent, the catch sets `stuckRef`/`stuckChange` (a distinct orange banner) INSTEAD of the transient red `syncError`, and returns; the push block and the idle full-state GETs are gated behind `!stuckRef.current` so the loop stops hammering the server and stops re-downloading the (discarded) 1.6 MB state every poll. Only the discard action resumes normal syncing.
- UI (`components/common/StuckChangeAlert.tsx`): orange banner "Saving is paused: a local change cannot be saved to the server", explains that discarding removes only this device's unsaved edits (everything already saved stays on the server), and offers the "Discard local changes and reload server data" button. Honors the existing alerts-muted toggle like every other banner.
- Discard action: clears the dirty WR ids, dirty fields, unsaved-edit/pending-actor/offline flags and `editVersion`, removes the pending storage key, then forces a clean reload by resetting `revision` to 0 with an unknown revision, which makes the next GET return the FULL server state; the reconnect path (no user edits anymore) replaces the stale local world record by record instead of merging abandoned records back in. This is the supported in-app replacement for the DevTools `localStorage.clear()` workaround.
- Deliberately NOT done: auto-discarding after N failures (silently dropping a user's edit without consent) and auto-reverting only the offending record (would require the client to recompute which record the server's message refers to; the atomic rejection message names one WR but delta sends whole collections; deferred until a need is proven).
- Verification: `npm run typecheck` in apps/web-portal, `node scripts/check-code-health.cjs` (cafm-store.tsx recorded in LEGACY_BASELINES at 625 lines, growth limit 685; stuck-change.ts 16 lines; StuckChangeAlert.tsx 18 lines), `node scripts/build-cloud.cjs`; then: reproduce a permanent rejection (edit a closed PM's stage via an admin path without a proof, or paste a state edit that violates a governance whitelist) and confirm the orange pause banner appears once instead of the red banner returning every few seconds; click discard, confirm the banner disappears, the app reloads the server state, and a subsequent normal edit saves; also confirm a transient failure (kill the network briefly) still shows the ordinary red banner and self-heals.
- `PLATFORM_VERSION` bumped to V54 (Section numbering: 104 = V54). No DB migration; no server (route.ts) changes; no mobile code changed, mobile stays V35.

## 105. V55 People & RBAC Database Batch (Stage C5: People, Roles, Onboarding as Proper Postgres Rows)

- Problem: after Stage C3 (Section 101), eleven People / RBAC / onboarding collections (236 records on 02-ESOC) still live as opaque whole-collection jsonb rows in `cafm_blocks_store`: users (13), userAccessProfiles (29), cifmPeople (58), craftspeople (16), craftpersonAbsences (3), roleDefinitions (9), siteRoleAssignments (92), siteRoleMappings (1), tradeRoleMappings (7), stakeholderTeams (4), onboardingRequests (4). The identity seam any future per-user authentication would need is locked inside the blobs, and relational questions (which person holds which role, absences per craftsperson, the onboarding funnel) require scoped JSON parsing.
- `scripts/supabase-v55-people-rbac-tables.sql` (production migration, pasted once into the Supabase SQL editor, idempotent, single transaction = atomic cutover, prerequisite: Sections 99+100+101 applied): eleven typed record tables: `public.users` PK (site_id, user_id from UserId), `user_access_profiles` PK (site_id, profile_id from id; PersonName is NOT unique across sites, so it cannot be the key), `cifm_people` PK (site_id, person_id), `craftspeople` PK (site_id, craftperson_id), `craftperson_absences` PK (site_id, absence_id), `role_definitions` PK (site_id, role_id), `site_role_assignments` PK (site_id, assignment_id from AssignmentId), `site_role_mappings` PK (site_id) (one mapping record per site, identity from the envelope), `trade_role_mappings` PK (site_id, trade), `stakeholder_teams` PK (site_id, team_id), `onboarding_requests` PK (site_id, request_id). Every table keeps `site_id`, `seq` (array order) and the complete `data` jsonb as the load-side source of truth, so API payloads never change; typed columns extract the identity and commonly filtered fields (nullable-safe casts: text = `b->>'key'`, int/numeric/bool = `nullif(...)::<type>`, arrays `coalesce(..., '[]'::jsonb)`, compound objects `coalesce(..., '{}'::jsonb)`; union of live record shapes verified field by field before generation). Practical indexes: site+seq everywhere plus role/username/employee/trade/craftperson/status/track/email lookups. Extraction is defined once per table in `cafm_*_row()` functions with matching `cafm_*_store_rows()` insert helpers; the one-time data move preserves array order with `with ordinality`, then the eleven blob kinds are deleted. `cafm_v55_backup` snapshots the pre-migration store rows permanently as the emergency-rollback source (RLS-blocked).
- Compatibility: the security_invoker view `cafm_blocks` becomes a 19-part union (store rows + jsonb_agg aggregation of all eighteen record kinds, every record kind driven by `cafm_site_revision` so each known site always emits them, `[]` when empty) still serving the identical `{site_id, kind, payload}` rows; zero application code changed (route.ts, V47 delta sync, V48 conditional GET, mobile V35 untouched). `cafm_save_state` keeps its exact signature and contract and now writes eighteen record kinds; duplicate identity within one save fails loudly (PK violation, transaction rolled back). `cafm_migrate_v44` repointed at the store + all eighteen record tables for fresh installs. The explicit service_role grant block covers the eleven new tables from day one inside the migration itself (the V49 lesson).
- Row owners deliberately NOT added: the platform has a single trusted writer (the server's service role) and record ownership is already expressed by existing fields (Requestor, assigned persons, submittedBy), so owner columns would duplicate data and pre-guess the auth model. Instead, the identity columns promoted here (users.user_id, user_access_profiles.username, cifm_people.username, craftspeople.username, craftperson_absences.craftperson_id, onboarding_requests.submitted_by / assigned_team_leader_id / completed_person_id) ARE the future RLS binding points for per-user authentication (an ESA IdP): binding auth.uid() to these columns is exactly where row-level policies would attach. Revisit when the save pipeline ever moves from whole-collection replacement to per-row deltas, which is the point where per-row ownership starts to matter.
- ESA portability: the file is plain Postgres SQL with no Supabase-proprietary features (RLS and role grants are standard PG; security_invoker is PG15+), so a pg_dump of schema+data can be restored onto ESA-internal Postgres with a self-hosted PostgREST in front of it; only the SUPABASE_URL / service-role env vars change. No Supabase Auth, FaaS or Storage is introduced.
- Verification: data-level simulation against the live production state (236 records: all PKs non-null and unique, every numeric/int/bool value castable, zero problems; users join userAccessProfiles on username = UserId) plus full structural conformance to the V49-V51 template (dollar-quote balance, section parity, grants). In the SQL editor: paste the file once and eyeball the built-in verification 9a-9e (row counts matching the live census, `state_identical = t` against cafm_v55_backup, kind census 45 distinct kinds for 02-ESOC, users-joined-to-profiles browse, absence-by-craftsperson and onboarding-funnel relational demos); then `notify pgrst, 'reload schema';` as harmless insurance. `npm run typecheck` (formality, no TS logic change beyond the version constant), `node scripts/build-cloud.cjs`; push, and after the Render deploy: hard refresh, confirm the sidebar shows Enterprise Edition · V55, make a small People edit (e.g. add a craftsperson) and confirm it saves, syncs and survives a refresh. `PLATFORM_VERSION` bumped to V55 (Section numbering: 105 = V55). No server (route.ts) changes; no mobile code changed, mobile stays V35.

## 106. V56 PM & Scheduling Database Batch (Stage C6: PM Schedules, Coordination, Suppression, Freezes, Missions, Blueprints)

- Problem: after Stage C5 (Section 105), the six PM & scheduling collections (150 records on 02-ESOC) still live as opaque whole-collection jsonb rows in `cafm_blocks_store`: schedules (75 PM schedules), pmCoordination (6 coordination rounds), suppressedPmOccurrences (32), locationFreezes (6), missionEvents (3), blueprints (28 maintenance templates). The PM story is the most relational data in the platform (schedule to building/equipment, blueprint to checklist, suppression to covering schedule, mission to freeze), so JSON parsing was required for every operational question about the maintenance plan.
- `scripts/supabase-v56-pm-scheduling-tables.sql` (production migration, pasted once into the Supabase SQL editor, idempotent, single transaction = atomic cutover, prerequisite: Sections 99-105 applied): six typed record tables: `public.pm_schedules` PK (site_id, schedule_id from ScheduleId; 41 typed columns covering target/frequency/suppression/coordination/planner defaults, both key spellings kept: level_name/room_code from levelName/roomCode and level_name_key/room_code_key from LevelName/RoomCode), `pm_coordination` PK (site_id, coordination_id from id; pms_id, wr_id, target_date, team_statuses and requirement_statuses as jsonb objects, discussion_log as jsonb array, decision_override nullable), `suppressed_pm_occurrences` PK (site_id, occurrence_id from id; suppressed_by/covered_by ids, frequencies, due_date), `location_freezes` PK (site_id, freeze_id from id; building/floor/room single ids plus floor_ids/room_ids arrays, allow_pm/allow_fj/allow_lj booleans), `mission_events` PK (site_id, event_id from id; mission_ref/criticality/facility_constraint, building_ids/floor_ids/room_ids arrays, freeze_id), `pm_blueprints` PK (site_id, checklist_code from ChecklistCode; ChecklistCode verified 28/28 unique while frequencyCode only has 6 distinct values and CANNOT key; trades, expected_hours, version, family, Steps kept as jsonb array). Every table keeps `site_id`, `seq` (array order) and the complete `data` jsonb as the load-side source of truth, so API payloads never change; practical indexes: site+seq everywhere plus frequency/target/building/checklist/coverage-id/criticality/due-date lookups. Extraction is defined once per table in `cafm_pms/cafm_pmc/cafm_spo/cafm_frz/cafm_mev/cafm_bpl_row()` with matching `_store_rows()` helpers; one-time data move preserving array order; `cafm_v56_backup` snapshots the six store rows permanently as the emergency-rollback source (RLS-blocked).
- Compatibility: the security_invoker view `cafm_blocks` becomes a 25-part union (store rows + jsonb_agg of all twenty-four record kinds, each driven by `cafm_site_revision`, `[]` when empty) still serving identical `{site_id, kind, payload}` rows; zero application code changed (route.ts, delta sync, conditional GET, mobile V35 untouched). `cafm_save_state` keeps its exact signature and contract, now writing 24 record kinds; duplicate identity within one save fails loudly (PK violation, atomic rollback). `cafm_migrate_v44` repointed for fresh installs. The explicit service_role grant block covers the six new tables inside the migration (V49 lesson).
- Live-data verification before generation: all six identity candidates unique and never empty across the live 02-ESOC state (schedules.ScheduleId 75/75, blueprints ChecklistCode 28/28), every numeric/int/bool value castable with zero exceptions (serialization check of all 150 records), the only nullable field in the batch is pmCoordination.decisionOverride, and every schedule bl_id and equipmentCode resolves against the buildings/equipment typed tables (the V53 rename cascade holds referentially). Referential demos shipped in section 9e of the file: schedules joined to buildings and equipment, blueprints joined to the schedules using them, suppressed occurrences resolved to their covering schedule, mission events joined to their freeze, and the freeze lock story.
- Verification: paste the file once in the Supabase SQL editor and eyeball section 9 (counts 75/6/32/6/3/28, `state_identical = t` vs cafm_v56_backup, kind census 45 distinct kinds for 02-ESOC, schedule/blueprint classical-table samples, the relational joins). `npm run typecheck` (formality), `node scripts/build-cloud.cjs`; then: push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V56, make one small edit in the PM area (e.g. edit a schedule's lead time or deactivate a freeze) and confirm it saves and survives a refresh. `PLATFORM_VERSION` bumped to V56 (Section numbering: 106 = V56). No server (route.ts) changes; no mobile code changed, mobile stays V35.
- Post-release fix V56.1 (found by Gregor in user testing, rides along in the V57 commit): Edit Checklist Blueprint allowed negative Expected hours. The Expected Hours input in `apps/web-portal/components/modules/ChecklistBuilder.tsx` now clamps NaN or negative values to 0 on change (`Number.isNaN(n) || n < 0 ? 0 : n`, `min={0}`, comment references the zod nonnegative rule and the V54 stuck-change guard); the schema already had `ExpectedHours: z.number().nonnegative()` in `packages/shared-schema/src/smart-pm.ts` so the server always rejected it, the clamp fixes the UI path. The Step Min/Max threshold inputs are deliberately NOT clamped: negative thresholds are legitimate for temperatures and pressures.

## 107. V57 Audits & QA Database Batch (Stage C7: Audit Findings, Inspections, Campaigns, Templates, Imports, QA Assignments, Failure Reasons, QA Audit Reports)

- Problem: after Stage C6 (Section 106), the eight audits & QA collections (97 records on 02-ESOC) still live as opaque whole-collection jsonb rows in `cafm_blocks_store`: auditFindings (43 findings), auditInspections (37 inspection-route entries), auditCampaigns (3), auditTemplates (5 checkpoint templates), auditImports (0 today), qaInspectorAssignments (3), qaFailureReasons (6), qaAuditReports (0 today). The audit story is inherently relational (finding to campaign to equipment, the inspection funnel per campaign, QA assignment to person and trades), so JSON parsing was required for every operational QA question.
- `scripts/supabase-v57-audits-qa-tables.sql` (production migration, pasted once into the Supabase SQL editor, idempotent, single transaction = atomic cutover, prerequisite: Sections 99-106 applied): eight typed record tables: `public.audit_findings` (53 typed columns after the finding_id identity, the record's own siteId being the leading site_id column rather than a duplicate typed one: campaign, location (site/building/room), equipment, checkpoint, findingType/urgency/conditionScore/operationalStatus, calculated_deadline stays TEXT because it can be the literal 'No action', validated-by fields, ai_intelligence_flags/inspector_photos/supporting_validation_evidence as jsonb arrays, ai_confidence_score numeric, duplicate_of/previous_year ids, is_recurring/is_disputed/is_overdue booleans, corrective action links (linked_wr_id, work_package_id, linked_pm_schedule_id, investment_project_id, investment_proposal jsonb), assurance_state, evidence and verification as jsonb objects, audit_trail jsonb array, severity/due_date/addressed_at/status analytics fields), `audit_inspections` (campaign, equipment, building, checkpoint, inspector, planned_date, route_order integer, accessibility, status, completed_at), `audit_campaigns` (name/provider, building_ids/systems/inspectors/selected_equipment_ids/inaccessible_equipment_ids arrays, planned/completed inspections counts, overall ratings NUMERIC because zod is z.number() 0..100 and not necessarily integer, workflow_stage, imported_documents array), `audit_templates` (category, checkpoints array), `audit_imports` (campaign_id, file_name, created_at, rows array), `qa_inspector_assignments` (person_name, trades/wr_types arrays), `qa_failure_reasons`, `qa_audit_reports` (inspector, executive_summary, recipients, total/passed/failed counts, trade_stats/items arrays). The two empty kinds got their column sets straight from the application schemas (AuditImport in lib/audit-assurance-types.ts, QAAuditReport in packages/shared-schema work-requests.ts), so the first import/report lands on a ready relational home. Every table keeps `site_id`, `seq` and the complete `data` jsonb as the load-side source of truth, so API payloads never change; RLS on, no policies; practical indexes: site+seq everywhere plus campaign/urgency/validation/assurance/status/equipment lookups on findings, campaign/status/inspector on inspections, category on templates, person on QA assignments. `auditAssurance` deliberately STAYS a JSON blob: it is a settings/config map (deadlineDays, SLA days, bonus/malus), not a record collection.
- First string-list kind: `qa_failure_reasons`. The qaFailureReasons collection holds plain text scalars (no object keys), so identity is (site_id, seq) with the reason text itself as a real `reason text not null` column next to the scalar `data` jsonb; the row function is `select p_site, p_seq, b #>> '{}', b` and the view part aggregates jsonb_agg(data order by seq), which round-trips the original string[] wire format exactly.
- Compatibility: the security_invoker view `cafm_blocks` becomes a 33-part union (store rows + jsonb_agg of all thirty-two record kinds, each driven by `cafm_site_revision`, `[]` when empty) still serving identical `{site_id, kind, payload}` rows; zero application code changed (route.ts, delta sync, conditional GET, mobile V35 untouched). `cafm_save_state` keeps its exact signature and contract, now writing 32 record kinds (32-entry sorted exclusion list in both save_state and migrate); duplicate identity within one save fails loudly (atomic rollback). `cafm_migrate_v44` repointed for fresh installs. The explicit service_role grant line covers all eight new tables inside the migration (V49 lesson).
- Live-data verification before generation: all five id-keyed kinds unique and never empty across the live 02-ESOC state (findings 43/43, inspections 37/37, campaigns 3/3, templates 5/5, QA assignments 3/3), every numeric/int/bool value castable with zero exceptions (serialization check of all 97 records, including findings with the literal 'No action' deadline), route_order a positive integer on every inspection. Structural checks all green: one begin/commit, balanced dollar quotes, view 32 union parts, save_state/migrate 32 pairs each, DDL-column vs row-function-expression parity parser 8/8 (the V55 42P13 lesson), no glued column names (the pad lesson from V56), exclusion list (32 entries) exactly twice. Relational demos shipped in section 9e of the file: findings joined to campaigns, findings by urgency/validation status, the inspection funnel per campaign, findings joined to the equipment register through the V53 rename cascade, and campaign ratings at a glance.
- Verification: paste the file once in the Supabase SQL editor and eyeball section 9 (counts 43/37/3/5/0/3/6/0, `state_identical = t` vs cafm_v57_backup, kind census 45 distinct kinds for 02-ESOC, findings/inspections render as classical tables; the failing first paste of the original broken file hit SQLSTATE 42701 "column site_id specified more than once" because seven kind specs carried a typed site_id duplicating the leading site_id column, the single transaction rolled back clean, and the generator now filters typed columns against the leading four and the checker gained a per-DDL duplicate-column-name guard).
- V57.1 post-release fix (`scripts/supabase-v57-1-save-skip-unchanged.sql`, production incident 2026-11-22 ~20:48): staging a QA verdict on WR 2026000072 repeatedly failed with Supabase SQLSTATE 57014 "canceling statement due to statement timeout" (earlier silent revert-style losses on 2026000003/2026000071 were the same failure caught by a hard refresh). Root cause: every save rewrote ALL 32 record tables (~2,700 rows) in one transaction while clients poll every 2.5s and auto-retry failed saves 2.5s later, so attempts queued on the cafm-save advisory lock until each died at the ~10s statement timeout; the suspected "Predefined Failure Reason" was timing correlation, not cause (revisions 50-54 prove identical saves succeeded in quiet windows). Fix, entirely server-side (no app change, no redeploy): cafm_save_state keeps its exact signature and contract but now diffs per kind, a record kind is deleted + re-stored only when its incoming payload differs from `jsonb_agg(data order by seq)` already held by its table, blob kinds replace only stored rows whose payload changed (absent kinds still removed, identical end state), and a best-effort `alter role service_role set statement_timeout = '30s'` adds headroom. A one-WR verdict save now rewrites 1 kind instead of 33; API payloads stay byte-identical; rollback = re-paste the V57 file (its save body definition restores the always-rewrite version). Verify 9a shows 32 diff guards and 9b the service_role rolconfig., finding/inspection/classical-table samples, the relational joins). `npm run typecheck`, `node scripts/build-cloud.cjs`; then: push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V57, make one small edit in the Audits area (e.g. edit a finding's severity or a QA inspector assignment) and confirm it saves and survives a refresh. `PLATFORM_VERSION` bumped to V57 (Section numbering: 107 = V57). No server (route.ts) changes; no mobile code changed, mobile stays V35. Remaining blob-backed record collection after this batch: fjNotifications (120 records).

## 108. V58 Fast Job Notifications Database Batch (Stage C8: Fast Job Notifications as Proper Postgres Rows)

- Problem: after Stage C7 and the V57.1 save fix, one record collection still lives as an opaque whole-collection jsonb row in `cafm_blocks_store`: fjNotifications (351 records on 02-ESOC at migration time, every one FJ_DISSATISFACTION). The notification story is inherently relational (notification to work request to recipient, unread counts, latest-first lists), so JSON parsing was required for every operational question.
- `scripts/supabase-v58-fj-notifications-table.sql` (production migration, pasted once into the Supabase SQL editor, idempotent, single transaction = atomic cutover, prerequisite: Section 107 + its V57.1 addendum applied): one typed record table, `public.fj_notifications` (site_id, seq, wr_id, recipient, data jsonb, notification_slug, created_at, kind, message, read boolean). Identity lesson from the live probe: the blob record id is only a slug `fjn-<WR-type>-<recipient>` with 3 distinct values across 351 records, so it cannot key the table; the app already dedupes on (wrId, recipient) and that pair is unique 351/351, so the primary key is (site_id, wr_id, recipient) and id lives on as notification_slug. Practical indexes: fjn_site_seq, fjn_site_created_at, fjn_site_recipient, and partial fjn_site_unread (site_id, created_at) where read is not true. Every row keeps the complete `data` jsonb as the load-side source of truth, so API payloads never change; RLS on, no policies; explicit service_role grant inside the file (V49 lesson).
- Compatibility: the security_invoker view `cafm_blocks` becomes a 34-part union (store rows + jsonb_agg of all thirty-three record kinds, `[]` when empty) still serving identical `{site_id, kind, payload}` rows; zero application code changed. `cafm_save_state` keeps its exact signature and the V57.1 per-kind diff guards, now skipping unchanged kinds across 33 record kinds (33-entry sorted exclusion list in both save_state and migrate, 3 occurrences total); `cafm_migrate_v44` repointed (33 performs, 35 or-exists). The V57.1 statement_timeout headroom block is re-applied harmlessly. `cafm_v58_backup` snapshots the fjNotifications blob rows for rollback (RLS-blocked).
- Live-data verification before generation: all 351 payloads are whole-object distinct, (wrId, recipient) is unique 351/351 with 117 distinct wrIds and 3 distinct recipients, createdAt is ISO-like text, read is boolean only (all false today), and the zod shape is {id, wrId, recipient, createdAt, kind, message, read?} (lib/cafm-data.ts; fj-satisfaction dedupes on the pair). Structural checks all green: one begin/commit, all seven dollar-quote tags exactly twice, view 33 union parts + 33 cafm_site_revision refs, save 33 diff guards / 34 end-ifs, migrate 33 performs + 35 exists clauses, exclusion list (33 sorted entries) exactly 3 times, DDL 10 columns with no duplicate names (the 42701 guard) matching the row function expression count, rollback section present. First paste attempt 23-11 failed with Supabase 42601 syntax error at or near do at do $grant$: the generated view statement was missing the bare terminating semicolon line after the last union part; the single transaction rolled back clean (nothing applied), the generator now emits the V57-style bare ; after the last view part, and the checker gained a view-terminator guard (fixed file md5 f871bc8de357b0ccc1f587aeaee0b19e).
- Verification: paste the file once in the Supabase SQL editor and eyeball section 9 (fj_notifications 351, state_identical = t vs cafm_v58_backup, kind census still 45 distinct kinds for 02-ESOC, the 9d-1 join of notifications to work_requests returns 351 rows, the per-recipient unread aggregation, and 9f showing 33 deployed diff guards). Then the pipeline: `npm run typecheck` (apps/web-portal), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`, commit `V58 Section 108 Fast Job notifications record table`, push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V58, trigger one Fast Job completion notification (or mark a notification read) and confirm it saves and survives a refresh. `PLATFORM_VERSION` bumped to V58 (Section numbering: 108 = V58). No server (route.ts) changes; no mobile code changed, mobile stays V35. This was the last blob-backed RECORD collection; 12 settings/config blob kinds remain by design; next candidates: rename audit logging, FK/typed integrity checks.

## 109. V59 Rename Audit Logging (Persistent Rename History for Buildings, Floors and Rooms)

- Problem: since V53 (Section 103) the rename cascade rewrites every stored reference for a building/floor/room rename, but leaves no persistent trace of WHO renamed WHAT, WHEN and with how much impact. After a refresh the only evidence a rename happened is the new codes themselves, and the impact preview shown in the confirm dialog is lost.
- Design: a new OPTIONAL blob collection `locationRenameLog` on DemoData, an array of entries { id: slug rl-<digits-of-at>-<kind>, at: ISO timestamp, actor: display name, siteId, kind: building | floor | room, from: string, to: string, impact: RenameImpactEntry[] (label + count per rewritten collection) }. Entries are stored oldest-first and capped at 100 (LOCATION_RENAME_LOG_CAP) via slice, so the state stays small. from/to strings come from the existing renameLabel(request); impact comes from the same runCascade counts the confirm dialog already shows, so log and preview can never disagree.
- Deliberate data-layer choice: NO database change. locationRenameLog is a blob-style optional collection (auditAssurance precedent), so the kind flows through cafm_save_state (exclusion list only names record kinds), the cafm_blocks view store part and cafm_migrate_v44 automatically. After the first rename the 02-ESOC kind census grows from 45 to 46 distinct kinds, which needs no action; the V58 file 9c comment stays historical.
- Write path: `applyLocationRename` in lib/location-rename.ts now returns `{ next, counts }` instead of just the state (runCascade always had both); its single call site in LocationsWorkbench updated. New `appendRenameLog(data, request, actor, counts, at)` appends one entry inside the SAME setData, so the log entry and the cascade are one atomic save (one revision bump). Actor resolution follows the BIMViewer precedent: profile.fullName from useActiveUserPermissions, falling back to the active person selector.
- Server validation: the stateSchema in apps/web-portal/app/api/cafm-state/route.ts is .strict(), so the new collection MUST be declared or every rename save would be rejected: added `locationRenameLog: z.array(z.object({ id, at, actor, siteId (all min 1), kind: z.enum([building, floor, room]), from, to (min 1), impact: z.array({ label: min 1, count: nonnegative int }) })).optional()`. route.ts grows 605 to 610 lines, well inside the LEGACY_BASELINES growth limit 665; the baseline itself is intentionally untouched (check-code-health rule: update a baseline ONLY when a file shrinks).
- UI: new components/modules/locations/LocationRenameHistory.tsx: a card below the 50/50 split on /locations, filtered to the active site, newest first, one row per rename with a kind badge, from, arrow, to, actor, the impact counts as plain text (e.g. 46 rooms, 75 equipment) and a local-locale timestamp; empty state reads "No renames recorded yet.".
- Verification: `npm run typecheck` in apps/web-portal, `node scripts/check-code-health.cjs` (LocationRenameHistory.tsx created at 37 lines; LocationsWorkbench 300; location-rename.ts 304; cafm-data.ts 98; route.ts 610 under the 665 limit), `node scripts/build-cloud.cjs`; then on /locations: rename a heavily referenced floor, confirm the impact dialog, hard refresh and see the entry in the Rename history panel with actor and per-collection counts; rename an unreferenced building and see the zero-impact entry. Server-side transcription test of the append + cap logic (105 simulated renames keep exactly the latest 100, display order newest-first, zero-impact renames still logged) passed before release.
- `PLATFORM_VERSION` bumped to V59 (Section numbering: 109 = V59). No DB migration; SQL editor not needed for this version; no mobile code changed, mobile stays V35. Next candidate: FK / typed integrity checks across the 33 record tables.

## 110. V60 Data Integrity Health Check (Snapshot Repair, Cascade Completion and Integrity Report)

- Problem: two real integrity defects surfaced at revision 65. Six PM work requests (2026000055-60, pmsId 00048-53) had their location columns cascaded to the renamed building S01-BL-111 by V53, but their PM provenance snapshot targetKey still points at the pre-rename composite (BL:S01-BL-1, FL:S01-BL-1|Level 0, RM:S01-BL-1|Level 0|S01-B1-L0-R1): the V53.1 governance whitelist deliberately rewrote only bl_id, LevelName and RoomCode. The legacy 2025-era audit family is frozen at pre-rename codes: 38 audit_findings buildingId plus 2 roomId, 19 audit_inspections buildingId, 3 audit_campaigns buildingIds, 1 cifmPeople and 3 onboardingRequests stationedBuildingId.
- Design decision: NO foreign keys. A whole-collection FK would hard-fail saves through legitimate transient states (BIM resync, not-created-yet equipment links) and wedge the workspace (V54 lesson). Instead: a report-only 42-check function plus two deterministic repair families.
- SQL migration scripts/supabase-v60-integrity-report.sql: one transaction, idempotent. Pre-repair notices (expect 6/0 and 38 2 19 3 1 3), backup table cafm_v60_repair_backup (PK src/site_id/row_key, RLS on, no policies, 8 on-conflict inserts, 70 rows in 6 groups on the production paste), R1 heals the six PM target_key columns plus their data jsonb targetKey copies, R2 heals the legacy family on 02-ESOC (audit_campaigns via jsonb_agg over jsonb_array_elements plus the jsonb buildingIds copy), then create or replace function public.cafm_integrity_report(p_site): 42 checks (31 error, 8 warn, 3 info), offenders capped at 25 per check, grants to service_role only, rollback from backup documented at the top, verification queries 9a-9g after the commit (9a production actuals 2026-11-23: every error check zero; info pm_coordination_without_wr = 1 and qa_person_names_unmatched = 0, because the access profiles do contain Mark Meyer, Thomas Wagner and Yvonne Becker; exactly 1 accepted warn family cifm_stationed_building_missing = 26, the cross-site legacy seed codes S02/S03/S04/S05-BL-1, a future cleanup candidate; 9d backup census 6 groups / 70 rows = 6/38/19/3/1/3 with no findings-room group; 9e all 43 findings resolve to live rooms; 9g kind census 46 unchanged). The first paste of the original draft failed at the pre-repair notices with SQLSTATE 42883 jsonb @> text[] and rolled back clean by the single transaction; the JSON handling was rewritten to jsonb-safe forms (jsonb_typeof guards, @> jsonb literals, jsonb_agg, to_jsonb ::text casts) and the whole file was rehearsed offline against a real PostgreSQL 16 with an exact reproduction of the live drift before the successful repaste.
- App changes: new lib/wr-target-repair.ts exports healWorkRequestTargetKey and migrateWorkRequestTargetKeys, wired into the cafm-state route stateSchema transform chain after migratePmState, so a stale browser save can never reintroduce the drift; lib/location-rename.ts composes the same heal into the workRequests and deletedWorkRequests cascade maps and adds five new cascade blocks (audit campaigns buildingIds, audit findings buildingId and roomId, audit inspections buildingId, cifmPeople and onboardingRequests stationedBuildingId), now 345 lines; lib/wr-governance.ts adds targetKey to the isPmLocationKeyChange whitelist so terminal PMs accept the renamed snapshot; route.ts now 611 lines.
- Why the SQL paste alone is not enough: the paste repairs the database, but the next save from a browser still holding a pre-rename copy of a drifted WR would push the old snapshot back. The deployed V60 app heals every incoming save, so push and deploy first, paste after, and do one small edit so the revision bumps and every browser pulls the repaired state.
- Excluded by design: ProblemLocation display strings (~370) and equipment TechnicalSpecifications.location (4) keep old codes in display text by the documented V53 display-text boundary; the COORD-02-ESOC-00040 pm_coordination row with wr_id null and the three unmatched QA inspector names are info checks, not repairs.
- PLATFORM_VERSION bumped to V60. Section numbering: 110 = V60. Live evidence, wire-verified 2026-11-23: the deploy needed one Render Manual deploy with clear build cache (build cache served the stale V59 artifacts even though commit 4ab70da landed complete); the paste healed the six WR targetKeys and the 64-row legacy family; the FJ 2026000085 edit bumped revision 65 to 66; the six WRs serve healed targetKeys, findings buildingId S01-BL-111, 46 distinct kinds, and the conditional GET answers unchanged:true at revision 66.

- V60.1 addendum (same section, no new version number, no PLATFORM_VERSION bump, no deploy): report-only fix to the Section 110 integrity report. The check `cifm_stationed_building_missing` joined `public.buildings` on the partition site, but `cifm_people` is a global directory replicated into every site partition (scopeData deliberately does not filter it), so every cross-site-stationed person was structurally flagged. `bad_cifm_building` now joins on `coalesce(p.stationed_site_id, p.site_id)` - the person's home site - in `scripts/supabase-v60-1-integrity-report-cifm.sql` (V60 function body verbatim except that one join line; single transaction, idempotent, grant to service_role only, no data touched). Production effect (live API query 2026-11-23: only 02-ESOC has rows; 59 stationed cifm rows there, 33 own-site = 29 x 02-S_V1, 2 x S01-BL-2, 1 x S01-BL-3, 1 x S01-BL-111, all resolving, 26 cross-site S02/S03/S04/S05-BL-1): the warn family STAYS AT 26 on 02-ESOC until the other four sites are seeded - the fix improves the semantics (correct home-site attribution; a building genuinely missing from a populated home site still flags) but not today's count; all 31 error checks stay 0. Rehearsed offline on a real local PostgreSQL with the full V44-V60 chain replayed, in two seedings (all five sites: post-paste warn 0, planted bogus own-site row still flags; 02-ESOC-only like production: post-paste warn 26, errors 0). Rollback: re-paste the V60 function (section 3 of `scripts/supabase-v60-integrity-report.sql`) or `drop function if exists public.cafm_integrity_report(text);`. `bad_onboarding_building` intentionally unchanged (onboarding_requests IS site-partitioned). Paste ACTUALS 2026-11-23 (Supabase SQL editor, wire-verified): paste Success; notice partition=26 / home-site=26; 9a 42 rows; 9b errors=0, warn_families=1; `cifm_stationed_building_missing`=26; 9c=33; 9f 42 checks - all matching the predictions above.

## 111. V61 Location Rename Log Record Table (first of the 12 blob kinds to a typed table)

- What: the `locationRenameLog` blob kind (introduced blob-style in V59, capped at 100 entries per site) moves to a real typed table `public.location_rename_log`, following the exact V58 pattern. Remaining store rows after this: 12 per site (8 collection kinds - auditAssurance, bimElementLinks, blueprintAuditLog, coordinationRequirements, featurePermissionOverrides, mobileMutationIds, pmMigrationNotes, sites - plus the optional auditSettings/ljStageMatrix/siteSlaConfig when present, plus 4 scalar kinds: blueprintHighWatermark, featureMatrixVersion, pmModelVersion, pmsOrderHighWatermark).
- SQL: `scripts/supabase-v61-location-rename-log-table.sql`, one idempotent transaction: backup of the blob rows to `cafm_v61_backup` (RLS on, no policies), the new table, `cafm_lrl_row`/`cafm_lrl_store_rows` helpers, the one-time data move out of `cafm_blocks_store`, the `cafm_blocks` security_invoker view widened to a 35-part union, grants to `service_role` (incl. the new table), `cafm_save_state` re-created with 34 per-kind diff guards (contract unchanged: advisory lock, revision check, SQLSTATE 40001, revision bump), and `cafm_migrate_v44` repointed for fresh installs. API payloads stay byte-identical; the app is deliberately untouched (no route.ts change, no mobile change, mobile stays V35).
- Identity lesson (V58 pattern): the rename id is a slug `rl-<digits-of-at>-<kind>` and can repeat when two renames of the same kind land in the same millisecond, so the PK is `(site_id, seq)` (array ordinality, unique by construction); `rename_id` stays as an indexed column. Columns: site_id, seq, rename_id, data jsonb (load source of truth), happened_at, actor, entry_site_id, entry_kind, from_code, to_code, impact jsonb.
- Rehearsal (offline, before any paste): full V44-V60.1 chain replayed on a local embedded PostgreSQL with 3 seeded blob entries; the file applied twice cleanly; 3 rows moved; store afterwards holds no locationRenameLog; backup = 2 rows; 9b round-trip state_identical = true on both sites; 9c = 35 distinct kinds on 02-ESOC (1 store + 34 record; was 46 while this kind was a blob); 9f = 34 diff guards; live `cafm_save_state` calls: changed payload bumped revision 66->67 and stored 3 rows, identical payload bumped 67->68 skipping the rewrite, wrong expected revision raised 40001; `cafm_integrity_report` still returns 42 checks / 0 errors.
- Verification: `npm run typecheck` (apps/web-portal), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`; pushed as `3ddfeeb` BEFORE the Supabase paste (house save-order law), then Gregor pasted the file once in the SQL editor on 2026-11-23 and ran section 9. ACTUAL paste results: 9a location_rename_log = 1 row (the single live rename entry), cafm_blocks_store = 12 rows, cafm_v61_backup = 1 row; 9b state_identical = true (714 = 714 bytes); 9c 46 kind_rows / 46 distinct kinds on 02-ESOC (12 store rows incl. 4 scalar kinds + 34 record kinds - census unchanged vs V60, the kind simply swapped store -> record); 9d showed the real row rl-20261123064921800-building (Mark Meyer, S01-BL-11 -> S01-BL-111, 2026-11-23T06:49:21.800Z, impact jsonb intact); 9e 12 store rows and no locationRenameLog; 9f 34 diff guards (rehearsal pg_get_functiondef = 34; the file has 35 occurrences of the phrase only because the 9f query text itself contains one). App check after deploy: sidebar V61, rename on /locations still logs to the Rename history panel and survives refresh. `PLATFORM_VERSION` bumped to V61 (Section numbering: 111 = V61). Rollback: re-paste `scripts/supabase-v58-fj-notifications-table.sql` (restores the 34-part view and V58 save/migrate bodies) and re-merge `cafm_v61_backup` over the store, per the file's bottom notes. Next candidates: the remaining store kinds (siteSlaConfig, coordinationRequirements, blueprintAuditLog, pmMigrationNotes, mobileMutationIds, auditSettings, ljStageMatrix, featurePermissionOverrides, sites, bimElementLinks, auditAssurance), or seeding the other four sites so the V60.1 cifm warn family drops 26 -> 0.

## 112. V62 Dedicated Change Log Table (configurable "important changes" audit)

- What: a dedicated `change_log` record table for important changes, with exactly the requested columns `old_key`, `new_key`, `old_value`, `new_value`, `modified_by`, `modified_date` (DD-MM-YYYY), `modified_time` (HH:MM:SS), `site_id` (plus `seq`, `entry_id`, `data` jsonb as load source of truth, `change_type`, `collection`, `record_key`, `at`). `old_key === new_key` for ordinary value changes; they differ only when the record key itself was renamed (location renames). PK is `(site_id, seq)` because the slug id `cl-<digits>-<n>` can repeat (V58/V61 identity lesson). Log is newest-first, capped at `CHANGE_LOG_CAP = 500` per site.
- Configurable list: new shared-schema module `change-log.ts` defines `CHANGE_LOG_TYPES` (10 types: location.rename, workRequest.created/status/assignment, equipment.status, locationFreeze.change, blueprint.change, pmSchedule.change, sla.change, person.change) and `ChangeLogSettings { siteId, rules: [{changeType, label, enabled}] }`, stored as the per-site `changeLogSettings` blob kind. SuperAdmin toggles rules on the new `/change-log` page ("What is logged" card, read-only for everyone else; `profile.isSuperAdmin` gate); default = all enabled (`isChangeTypeEnabled` falls back to true).
- Appender: pure `diffChangeLog(prev, next, siteId, actor, atISO, settings)` in `lib/change-log.ts` diffs the watched collections (WR status/assignment/creation, equipment status, freezes, blueprints, schedules, cifm people, SLA config, and location renames detected by identity-swap with otherwise-equal payload) and emits entries only for enabled rules. Hooked into `setUserData` in `lib/cafm-store.tsx` inside the SAME atomic setData, so the log entry and the change are one save (one revision bump) — same pattern as the V59 rename log. `changeLog` and `changeLogSettings` declared in `cafm-data.ts` DemoData and in the strict `stateSchema` of `app/api/cafm-state/route.ts` (route.ts grows 611 -> 618 lines, under its 665 baseline).
- UI: `/change-log` page (`ChangeLogView` grid: date, time, type, collection, key old→new, old/new value, modified by; filters by type + free text, newest first) + `ChangeLogSettingsCard`; sidebar entry "Change Log" (ScrollText icon) under Administration. No mobile change (mobile stays V35).
- SQL: `scripts/supabase-v62-change-log-table.sql` — same pattern as V61: backup to `cafm_v62_backup`, the table, `cafm_clg_row`/`cafm_clg_store_rows`, one-time data move out of `cafm_blocks_store`, `cafm_blocks` view widened to a 36-part union, grants incl. `public.change_log`, `cafm_save_state` with 35 diff guards, `cafm_migrate_v44` repointed. Before the paste the `changeLog` kind flows as a blob and keeps working; after the paste it is served from the table — both directions safe, API payloads byte-identical. Rehearsed offline (V44-V61 replay on local PostgreSQL, 2 seeded entries): applied twice cleanly, round-trip identical, 9c = 36 distinct kinds on 02-ESOC, 9f = 35 guards, live save/conflict paths verified, integrity report still 42 checks / 0 errors.
- Verification: `npm run typecheck` (apps/web-portal), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`; pushed as `46c5e91` BEFORE the Supabase paste (house save-order law); Gregor pasted the file once on 2026-11-23 and ran section 9. ACTUAL paste results: 9a change_log = 0 rows / store = 12 / backup = 0 (log starts empty, no blob existed); 9b vacuous (empty backup); 9c 47 kind_rows / 47 distinct kinds on 02-ESOC (12 store + 35 record, +1 vs V61 because record kinds always emit); 9d 0 rows; 9e 12 store kinds, no changeLog; 9f 35 diff guards. App after deploy: sidebar Enterprise Edition · V62, /change-log page live with all 10 rules enabled, and a real WR status change (2026000006, Issued 50% -> Technically Completed 78%, Mark, 23-11-2026 14:09:01) logged automatically — the end-to-end path works. `PLATFORM_VERSION` bumped to V62 (Section numbering: 112 = V62). Rollback: re-paste `scripts/supabase-v61-location-rename-log-table.sql` and re-merge `cafm_v62_backup`, per the file's bottom notes.

## 113. V63 Dashboard Recent Activity History Browser
- Problem: the dashboard Recent Activity panel showed only the six most recent Activity entries across all work requests, with no way to see older history, no search, and no batching; the work request Activity streams themselves are complete in the client state, only the panel truncated them.
- UI (`apps/web-portal/app/page.tsx`): the panel rows stay visually identical (date, WR id, user, text) but the panel is now a history browser over the flattened workRequests Activity streams: a keyword search box filters case-insensitively across WR id, actor name, entry kind, entry text and date; the list lives in its own fixed max-height (480px) scrollable region rendering the first ACTIVITY_PAGE_SIZE = 20 matching entries; scrolling to within 48px of the bottom lazily extends the visible window by another 20 entries (pure React state, no network round-trips: the full site state is already client-side); a live counter shows "Showing X of Y" and a hint row appears while more entries remain unrendered; typing a new keyword resets the window to the first 20 matches; distinct empty states for "No activity recorded for this site yet" vs "No entries match your search".
- No data-model, API, save-path, database or mobile changes; the `workRequests` payload and the Activity streams are untouched; the feature is purely client-side in one file.
- Verification: `npm run typecheck` (apps/web-portal), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`; then: push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V63, type a keyword in the Recent Activity search box and confirm only matching entries show with the counter reflecting the filter, scroll to the bottom and confirm further entries appear in batches with the counter growing, clear the search and confirm the full history count appears. `PLATFORM_VERSION` bumped to V63 (Section numbering: 113 = V63). No DB migration; SQL editor not needed for this version; no mobile code changed, mobile stays V35.

## 114. V64 Global Search Across the Platform
- Problem: every module had its own filtering, but there was no single place to look something up by a code you happen to know: a WR number, a room code, a building code, a freeze period, a person.
- UI: new `apps/web-portal/components/modules/GlobalSearch.tsx` (286 lines) wired into the TopBar (`MainLayout.tsx`), hidden on screens narrower than lg: one search box reading the live client state (same store every panel uses, zero extra network round-trips) and searching nine categories at once with case-insensitive substring matching: Work Requests (WR_ID, type, description, status, problem location, building/room), Buildings, Floors, Rooms (codes and names), Equipment (code, name, local name, category, manufacturer, model), PM Schedules (schedule/checklist code, title, frequency, target key, location) to `/preventive-maintenance`, Freeze Periods (id, title, description, responsible person, date range, building; extra search terms "freeze"/"freeze period") to `/freezes`, Craftspeople to `/scheduler`, CIFM People to `/admin/rbac`; results render in a grouped dropdown with category counters, at most 5 hits per category with a "+N more · open module" link per group, best-match scoring (exact > prefix > substring), distinct empty state; keyboard support: "/" anywhere outside an input focuses the box, ArrowUp/ArrowDown cycle the flat result list, Enter opens the selection, Escape and outside-click close.
- Scope decision (v1): each hit navigates to the module page that owns the entity; handing focus to the exact item inside each module (e.g. query param + effect per page) is deliberately out of scope and a future candidate, as is searching the audit family and the change log.
- Verification: `npm run typecheck` (apps/web-portal), `node scripts/check-code-health.cjs` (GlobalSearch.tsx new file, 286 lines under the cap), `node scripts/build-cloud.cjs`; then: push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V64, press "/" and type e.g. a WR number, a room code, a building code and the word "freeze"; confirm grouped results appear with counters, Enter opens the module, "+N more" links work and Escape closes. `PLATFORM_VERSION` bumped to V64 (Section numbering: 114 = V64). No DB migration; SQL editor not needed for this version; no mobile code changed, mobile stays V35.

## 115. V65 Global Search Focus Hand-Off + Equipment Split-Pane Scroll
- Problem (user report): clicking an equipment hit in the global search opened the /equipment page without selecting the item, and selecting a row deep down the equipment table left the details panel hidden because the list and the details scrolled together as one page. Work request search hits likewise opened only the queue page without opening the selected WR's details popup.
- Global search deep links (`components/modules/GlobalSearch.tsx`): `SearchCategory` gained an optional per-hit `buildHref`; work request hits route by `WR_Type` to `/preventive-maintenance?wr=`, `/fast-jobs?wr=` and `/long-jobs?wr=` (the queue pages' existing `?wr=` deep-link effect opens the WR details popup right away), equipment hits route to `/equipment?eq=<EquipmentCode>` (the registry's existing `?eq=` preselect opens the details panel). Group counters and the "+N more · open module" links keep the plain module href.
- Queue deep link made reactive (`components/modules/work-requests/useWorkRequestsQueue.ts`): the `?wr=` effect reads `useSearchParams` instead of `window.location` at mount only, so clicking a search hit while already on the queue page still opens the popup; after applying, the query is stripped with `router.replace` so closing the popup and re-clicking the same hit reopens it; on PM the effect also switches `pmView` from the hub back to the queue so the popup is always visible.
- Equipment registry (`components/modules/EquipmentRegistry.tsx`): the `?eq=` deep link is likewise reactive on the param (same strip-after-apply semantics), and the layout no longer scrolls as one page: on lg screens the list column and the details panel each get `h-[calc(100vh-14rem)]` with their own `overflow-y-auto`, so a selection from row 100 keeps the row in place and the details visible from the top of the right pane (the details remount on selection, so they always start at their own top); below lg the details stack under the list and scroll into view on selection. The pages `/equipment`, `/preventive-maintenance`, `/fast-jobs` and `/long-jobs` wrap their content in `React.Suspense` (Next 14 requirement for `useSearchParams`).
- No data-model, API, save-path, database or mobile changes; the feature is purely client-side in existing files.
- Verification: `npm run typecheck` (apps/web-portal), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`; then: push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V65, press "/" and type an equipment code: Enter must open /equipment with the item selected and its details visible without scrolling the page; type a PM WR number: Enter must open the PM queue with that WR's popup open; repeat with an FJ number (FJ queue + popup) and an LJ number (LJ queue + popup); confirm the popup also opens when you search while already on the queue page; on the /equipment page scroll deep into the table and select another row: the details pane must update at its own top with no page scroll. `PLATFORM_VERSION` bumped to V65 (Section numbering: 115 = V65). No DB migration; SQL editor not needed for this version; no mobile code changed, mobile stays V35.

## 116. V66 Person Permission Exceptions (Brainstorm)
- Problem (user request): role-based permissions alone cannot express "this person sees Fast Jobs but never edits one" or "this person cannot open Fast Jobs at all", and the People & Permissions console had no place to manage per-person deviations from the role defaults.
- Model: `UserAccessProfile` gained the optional `permissionExceptions { added: string[], removed: string[], updatedBy?, updatedAt? }` (shared-schema AND the save route's local profile schema; no DB migration, `userAccessProfiles` stays a blob kind; nothing changes for anyone until an admin sets an exception). Key namespaces: capability flags (`canCreateFJ`…), feature permission strings (`workRequests.readAll`…), and module keys (`module.fastJobs`…).
- Enforcement: `resolveEffectivePermissions` (lib/access-profiles.ts) applies the exceptions AFTER the role union, denies always, but grants never for QA/audit capabilities or the strictly role-determined flags (`canCloseWR100`, `canReopenCancelledWR`, `canEditSlaDates`, `canChangeIssuedWRChecklist`) and never for non-boolean keys; `useApp.canAccess` applies them to feature permissions, with grants never for the hard-locked admin features; module keys hide the sidebar entry (lib/person-modules.ts catalog, MainLayout) and block the page (PM/FJ/LJ queue pages render a no-access card; Administration pages are deliberately not revocable). Super Admins are never restricted (enforcement and UI both skip them). Server-side WR governance still checks roles: enforcement of the exceptions is client-side in this brainstorm stage.
- UI: People & Permissions gained the tab "6. Person Permission Exceptions (Brainstorm)"; nothing else in the console changed (user request: "Role Capabilities & Permissions" stays as is). New component `components/modules/long-jobs/PersonPermissionExceptions.tsx` (~345 lines): searchable person picker with divergence chips ("+N added" emerald, "-N removed" rose, "role defaults" slate) and Super Admin badges, a Super-Admin info banner, an own-access warning, and a three-section panel: Module access (Default/Revoke), Feature permissions and Operational capabilities (grouped, free-text filter per section, Default/Grant/Deny three-state controls, effective-vs-inherited badges "Yes · added" / "No · denied" / "Yes · from roles" / "No · from roles"), plus "Reset to role defaults" and a last-edited (DD-MM-YYYY HH:MM) line; everything is read-only below Super Admin / Site Admin.
- Also extracted `resolveActiveProfile` into lib/access-profiles.ts (the profile matching that useActiveUserPermissions used inline); useActiveUserPermissions and useApp now share it.
- Constraints recorded for the eventual graduation from brainstorm: capability group labels are duplicated from UserAccessMatrix until this becomes the flagship system; audit trade/type arrays are not exception-managed (booleans only); per-person history beyond updatedBy/updatedAt is future work; module enforcement covers the client (sidebar + route pages).
- Verification: `npm run typecheck` (shared-schema FIRST, then apps/web-portal), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`; then: push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V66; open People & Permissions → tab 6; pick a persona (not Mark), deny "Create FJ" and "Complete 78%" and confirm the action buttons disappear for that persona; revoke the "Fast Jobs" module for the same person, switch persona, confirm the Fast Jobs sidebar entry is gone and /fast-jobs shows the no-access card; "Reset to role defaults" restores everything. `PLATFORM_VERSION` bumped to V66 (Section numbering: 116 = V66). No DB migration; SQL editor not needed for this version; no mobile code changed, mobile stays V35.

## 117. V67 Person Permission Exceptions: SQL Projection + Change-Log Trail
- Problem (Section 116 follow-up, first recorded graduation item): permissionExceptions live only inside the userAccessProfiles blob (unqueryable in SQL) and per-person history stops at updatedBy/updatedAt, so there is no "who changed what, when" trail.
- Normalized SQL projection: `scripts/supabase-v67-person-permission-exceptions.sql` creates `public.person_permission_exceptions`, a VIEW with one row per person and permission key: site_id, profile_id, person_name, full_name, primary_role, is_super_admin, permission_key, mode (`added`/`removed`), updated_by, updated_at; all sites at once. Deliberately NO synced child table and NO triggers: `cafm_save_state` deletes and reinserts every `user_access_profiles` row of a site on each save, so a trigger-synced child table would fire per save and could still race the replace; a pure projection of the guaranteed source (`user_access_profiles.data`) cannot drift. The app never reads the view - it is a Supabase SQL-editor query surface ("who deviates from role defaults in the estate", "who is denied canCreateFJ"). Views cannot carry RLS: service_role-only select grant, the underlying table keeps RLS. Idempotent paste; rollback = drop view, which changes nothing for the app.
- History through the existing change log (no new tables): `CHANGE_LOG_TYPES` gained `person.permissionException` (label "Person permission exception added / changed / removed"); the save-pipeline diff (`lib/change-log.ts`) now also compares prev vs next `userAccessProfiles` per person, watching ONLY the `permissionExceptions` object (recordKey = personName with id fallback, so a profile edit that does not touch exceptions never logs): the first exception logs a created entry, every edit logs old -> new (including who/when from the slot), and "Reset to role defaults" logs a removal entry (old value shown, new value empty); cap 500 unchanged. `change_log.change_type` is free text, so the rows arrive through the existing diff-save path with no SQL table change; `/change-log` shows them with the new filter option automatically (both lists come from `CHANGE_LOG_TYPES`).
- Settings resilience: sites whose saved changeLogSettings predate V67 have no stored rule for the new type; `isChangeTypeEnabled` defaults missing rules to enabled, so logging works regardless, and `ChangeLogSettingsCard` now merges the full `CHANGE_LOG_TYPES` catalogue into the shown/toggled rule list (missing rules display enabled) instead of rendering only the stored rules.
- Verification: `npm run typecheck` (packages\shared-schema FIRST, then `npm run build` there so dist exposes the new type to web-portal - the V66 lesson), `npm run typecheck` (apps\web-portal), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`; then push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V67; in People & Permissions tab 6 deny one capability for a test persona, let it sync, open /change-log and confirm a `person.permissionException` entry appears (person, who, when, old -> new), and that "Reset to role defaults" logs another entry; then paste `supabase-v67-person-permission-exceptions.sql` once in the Supabase SQL editor and run section 9: the view must show exactly the exception(s) you set (mode + updated_by) and return to 0 rows after the reset sync. `PLATFORM_VERSION` bumped to V67 (Section numbering: 117 = V67). One SQL-editor paste this version; no mobile code changed, mobile stays V35.

## 118. V68 Remote Ground Stations Catalogue + Splat Showcase Library
- Problem (user request): ESA also operates small, mostly unstaffed antenna sites around the world (ESTRACK). They need a place in the platform as a "logical DB": small technical building (max 5 rooms), antenna(s), backup power (UPS + diesel generator), ops computers, KaBa door access, fire + intruder alarms, CCTV, fence, helipad at some sites; only certain selected technicians travel there. Separately, the user wants Gaussian-splat 3D captures (drone flight + ordinary photos, cheap) instead of BIM models at such sites and for selected rooms (ESOC power plant, EAC ISS training rooms), plus embedded superspl.at examples to demo the concept to management and train technicians. The in-app splat viewer is explicitly deferred until the user's viewer test in another project concludes.
- Research (recorded 2026-11-24): the ESTRACK core network is seven ESA-owned stations in seven countries operated by ESOC's Network Operations Centre - Kourou (French Guiana, 15 m TT&C + 1.3 m acquisition, 1992), Santa Maria (Portugal, Azores; 5.5 m, 2008, the smallest), Kiruna (Sweden, KI1 15 m + KI2 13 m, 1990), Redu/ESEC (Belgium, campus with 40+ antennas, part of ESTRACK since 1967), Cebreros (Spain, DSA 2 35 m, 2005), Malargüe (Argentina, DSA 3 35 m, 2012), New Norcia (Australia, DSA 1 35 m + NNO2 4.5 m + DSA 4 35 m from 2025/26). superspl.at (public SuperSplat scene gallery run by PlayCanvas) is the embed source: every published scene has an Embed dialog producing an iframe snippet; the SuperSplat Viewer is open source and can later be self-hosted when the viewer integration lands.
- Stations catalogue (`apps/web-portal/lib/remote-stations.ts`, NEW, read-only typed data): the seven stations with code, name, country, region, lat/lon, timezone, kind (dsa/ttc/campus), commissioned year, per-antenna records (id, dish size, bands, since, purpose), the max-5-rooms building list, helipad (null = to confirm), notes, and the STANDARD STATION KIT: a 15-item systems checklist in five categories (Antenna & RF: dish/drive, RF chain, baseband+timing; Backup power: UPS, diesel generator + fuel, distribution; Compute & ops IT: ops computers, WAN links to ESOC; Security & safety: KaBa access, fire alarm, intruder alarm, CCTV; Building & site: HVAC, fence & gates, lightning protection). Commercial augmented-network partner stations (KSAT, SSC, Goonhilly, ...) are deliberately out of the catalogue. Promotion of any station to a full CAFM site partition is V69+ (documented, not built).
- UI: new module page `/ground-stations` (sidebar "Workspace" section after the 3D BIM Viewer, Radio icon; module key `groundStations` added to PERSON_MODULE_CATALOG so V66 exceptions can revoke it; the usual no-access card applies). Tab "Stations": searchable station list + detail panel (kind badge, coordinates with OpenStreetMap link, timezone, managed-by, antenna table, rooms chips, the grouped standard-kit checklist, helipad status) plus two planning boxes: Technician clearance (planned on top of the V66 person exceptions) and the splats plan with a jump to the library. Tab "Splat 3D library": explainer box (why splats + how to embed), category filter, add form (paste superspl.at iframe code from the Embed dialog OR the scene URL; title; category showcase/training/stationCapture; optional binding to a station code; optional free-text room target like "ESOC Power Plant"; description), card grid with iframe renders (lazy, fullscreen), superspl.at scene link, delete for Site Admin/Super Admin, empty state.
- Persistence: NEW blob collection `splatShowcases` (schema `SplatShowcaseSchema` in `packages/shared-schema/src/splat-showcase.ts` with the superspl.at-only frame host pattern `SPLAT_EMBED_HOST_PATTERN`; at least one of sceneUrl/embedSrc required; entry: id, siteId, title, category, sceneUrl?, embedSrc?, stationCode?, captureRef?, description?, addedBy, addedAt). DemoData gained the optional field; the save route's strict stateSchema gained `splatShowcases: z.array(SplatShowcaseSchema).optional()`; the generic blob-store fallback in `cafm_save_state` and the generic `cafm_blocks` view already handle unknown kinds, so NO SQL migration is needed; sync stays per-site partitioned (entries carry siteId and filter by the active site).
- Verification: `npm run typecheck` (packages\shared-schema FIRST, then `npm run build` there so dist exposes the new type - the V66 lesson), `npm run typecheck` (apps\web-portal), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`; then push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V68 and the "Ground Stations" entry; open the page, walk the seven stations (antenna table, rooms, standard kit, map link); open the Splat 3D library tab, add an entry by pasting a superspl.at iframe code or scene link (a non-superspl.at URL must be rejected with a message), confirm the iframe renders and the entry survives a reload (sync persisted it), delete it as admin. `PLATFORM_VERSION` bumped to V68 (Section numbering: 118 = V68). No SQL paste this version; no mobile code changed, mobile stays V35.

## 119. V69 Splat Library Editing + Annotated Share Links + Manage Permission
- Problem (user report after the first V68 demos): (a) the annotated training versions live at superspl.at SHARE links (https://superspl.at/s?id=…, "points on the splat are marked, click zooms in") but the plain embed dialog output seemed to lose them, so they must be addable as a bare link; (b) showcase entries could only be added or deleted, never edited; (c) who may edit the Ground Stations module was hardwired (Site Admin / Super Admin) instead of being governable by the platform's own permission system.
- Investigation (wire-verified 2026-11-24 via direct requests to superspl.at): a share link is a complete standalone SuperSplat Viewer page: HTTP 200, no X-Frame-Options, and the embedded sse-bootstrap JSON contains the owner's settings incl. the annotations themselves (verified on https://superspl.at/s?id=80104115: six annotations named "1", "2", "3", "Front wheel"…), each carrying its own camera position, so click-to-zoom works anywhere the page is framed. The earlier "embed doesn't work" impression came from embedding a splat whose share state has NO annotations (e.g. s?id=35b1f2f9 serves annotations: []). Conclusion: paste the SHARE link for training entries.
- SplatLibrary (`components/modules/ground-stations/SplatLibrary.tsx`, rewritten): the paste box accepts share links, scene links and iframe code (superspl.at-only host rule unchanged); rendered iframes send `allow="fullscreen; xr-spatial-tracking"` so the viewer's own full-screen button works; every card gained an Open-full-page link (scene/group page), an Edit pencil (opens the same form prefilled; Save updates title/category/link/station/room/description and stamps editedBy/editedAt on the entry while addedBy/addedAt remain the creation record) plus the unchanged delete; the explainer box explains the training story and the share-link format; training-category cards show a "click the numbered points" hint.
- Permission: NEW `groundStations.manage` (shared-schema Permission enum + default for SiteAdministrator; SuperAdmin has all options automatically; FEATURE_GROUPS row "Manage Ground Stations & Splat Library" in the rbac-matrix). SplatLibrary editing now follows `canAccess("groundStations.manage")` instead of the hardwired role check, so it is configurable per role (Feature Matrix, the existing tab renders the new row automatically) and per person via the V66 exceptions (grants and denies in the Feature permissions section, the row appears automatically; not hard-locked, so grants are allowed). Seeing the page/module stays revocable per person through module.groundStations (V68) and, by role defaults, every role sees the module.
- Verification: `npm run typecheck` (packages\shared-schema FIRST, then `npm run build` there - the dist lesson), `npm run typecheck` (apps\web-portal), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`; then push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V69; in the Splat library add a training entry by pasting an annotated share link (e.g. …/s?id=<hash with points>) and confirm the numbered annotations show inside the card and clicking one flies the camera; edit the entry (title, category, description) and confirm the card and the "edited by" line update; as a non-managing persona confirm the Add/Edit/Remove buttons disappear; in People & Permissions tab 6 deny+grant "Manage Ground Stations & Splat Library" for a persona and confirm the buttons follow; in the Feature Matrix toggle the new row for a role and confirm the behaviour follows. `PLATFORM_VERSION` bumped to V69 (Section numbering: 119 = V69). No SQL paste; schema edits flow through the existing blob validation (splatShowcases entries with the new optional editedBy/editedAt fields save unchanged for old data); shared-schema dist must be rebuilt. No mobile code changed, mobile stays V35.

## 120. V70 Local Equipment Code + Advanced Equipment Filtering
- Problem (user request): (a) equipment needs a human-readable operational identifier separate from the permanent internal ID: structure [Location]_[Installation]_[Subcomponent], e.g. E-1_ARLT1 = main outdoor-air installation, E-1_ARLT1_FT1 = its air filter, E-1_ARLT1_P1 / E-1_ARLT1_P2 = its pumps; short but understandable abbreviations are preferred (DOOR, LADD, WIND, ALAR, FEXT, UV), and the code MUST NOT be used as the database primary key because it may be renamed when equipment, locations or conventions change. (b) the equipment tree views could only be filtered by the quick search and the status checkboxes, while the flat table offers a filter input on every column; the tree should filter by any field like the flat view. (c) a way to build more advanced filters with AND/OR combinations was wanted.
- Local Equipment Code: the shared-schema Equipment already carried an optional LocalEquipmentCode (schema unchanged, so no dist rebuild and no SQL: existing rows parse and old data with values like HVAC-GF-001 stays valid). Surfaced everywhere: new "Local Code" column in the flat table, added to the quick-search fields and to the global search equipment fields, shown next to the EQ ID in the details header, editable in the General tab (trimmed on save) and settable in the Add Equipment modal. Guidance, not law: LOCAL_EQUIPMENT_CODE_PATTERN plus the structure hint and the recognisable-abbreviation advice render under the input (amber warning when a non-empty value deviates from the recommended structure, e.g. spaces or odd characters); nothing blocks a save and nothing cascades on a rename, because EquipmentCode remains the immutable internal key referenced by work requests, schedules and QR labels.
- Filter engine (NEW lib/equipment-filters.ts, pure logic): EQUIPMENT_FILTER_FIELDS (18 fields incl. Local Equipment Code, Manufacturer, Model, Serial number, 3D BIM link yes/no, Replacement cost numeric), text and numeric operator sets, evaluateCondition and evaluateAdvanced (rows combine top to bottom with the per-row AND/OR connector: A or B and C means (A or B) and C), and buildEquipmentMatcher: quick search (field list now also covers local code, manufacturer, model, serial number, criticality) AND status checkboxes AND per-field contains rows AND the advanced conditions.
- Filter UI (NEW components/modules/equipment/EquipmentFilterPanel.tsx): the useEquipmentFilters hook owns all filter state and renders the toolbar (quick search, status dropdown, "Filters (n)" toggle) plus a collapsible panel: per-field "contains" rows (add/remove any field, AND semantics) and the advanced AND/OR condition builder (connector in front of each row, operator set adapts to the field type, value input hidden for the is-empty operators, live "X of Y equipment match" counter, clear button). The panel is basis-full inside the registry toolbar row, so it lays out under the toolbar on every view.
- Registry integration (components/modules/EquipmentRegistry.tsx): the inline search/status state and the hardwired matches() were replaced by the hook; all three views (equipment tree, location tree, flat table) now filter through the same matcher, which is exactly what makes the tree "filter by any field like the flat view"; tree/location useMemo deps moved to the hook's signature string. AddEquipmentModal moved out to components/modules/equipment/AddEquipmentModal.tsx (the registry sat at 541 of its 550-line cap; the new file also gained the optional local-code input with the same guidance).
- Verification: `npm run typecheck` (apps\\web-portal only; NO shared-schema change this version), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`; then push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V70. In the registry: flat view shows the Local Code column with working column filter; set E-1_ARLT1 style local codes on an installation and its subcomponents and confirm search by the code prefix finds them in ALL three views; details panel shows "EQ ID · local code", the General tab edits it with the hint and saves (activity log records the change); Add Equipment accepts an optional local code; a value with spaces shows the amber warning but still saves. Advanced filter: add "Criticality equals Critical" and "Status contains Repair" combined with OR and confirm only equipment matching either is shown in tree, location and flat views, with the live match count; a single condition row still filters the tree (nodes with matching descendants stay visible with branches expanded). Global search finds equipment by local code. `PLATFORM_VERSION` bumped to V70 (Section numbering: 120 = V70). No SQL paste; no mobile code changed, mobile stays V35 (its store already searches LocalEquipmentCode).

## 121. V71 Discreet Filter Popover + Local Equipment Code Seeding
- Problem (user request after V70 went live): (a) populate the database with demo Local Equipment Codes so the new field, column and searches have realistic data behind them; (b) the filter panel from Section 120 works, but it is too prominent: a full-width band with uppercase headers and two long explanation sentences that pushes the registry content down as soon as it opens; the user wants the filters "more discrete".
- Discreet filter UI (components/modules/equipment/EquipmentFilterPanel.tsx): the field-filter rows and the advanced AND/OR builder moved from the basis-full band into a compact dropdown popover anchored to the "Filters" button, implemented as a details/summary element exactly like the existing status dropdown, so it opens over the content instead of shifting the table, tree or location view down. The explanation sentences ("every active row must match (AND)..." and "rows combine top to bottom...") became title hover tooltips on the two small section labels; the add-field/add-condition buttons became quiet underlined text links; the "X of Y equipment match" counter and the clear link only render while a filter is active. The button keeps the subtle blue highlight with the active-filter count. Functionality is unchanged: same matcher, same per-field AND rows, same top-to-bottom AND/OR evaluation; the hook no longer returns a separate panel element (the registry renders only the toolbar, EquipmentRegistry.tsx drops the filters.panel line).
- Local Equipment Code seeding (NEW scripts/supabase-v70-1-local-equipment-codes.sql, an addendum to Section 120 with no new section number; data-only, no schema change): for every equipment row in every site the script builds a code following the [Location]_[Installation]_[Subcomponent] convention: the location part is the building id uppercased (non [A-Z0-9-] stripped, SITE fallback), the installation part is a recognisable abbreviation picked from the equipment name through a 53-entry dictionary (FEXT, UV, LADD, WIND, DOOR, ALAR, ARLT, AHU, CHIL, P, FT, GEN, PNL, ...) with the first word of the name as fallback, plus a sequence number per site+building+abbreviation; children append their own abbreviation and sequence to the parent's full code, one hierarchy level per pass (Installation, then SubEquipment, then Component); leftover records without a usable parent get location-based codes that continue the used numbers. The script writes each code into the data jsonb AND the local_equipment_code mirror column (both are updated together because the API serves the jsonb payload while the column serves SQL tooling), then bumps cafm_site_revision per touched site so every portal and mobile client refetches instead of serving its cached copy. Guards refuse to run against a pre-V50 layout or while legacy equipment blobs still sit in cafm_blocks_store. Safe to run twice (deterministic ordering regenerates the same codes); overwrites every existing LocalEquipmentCode value; EquipmentCode, the immutable internal ID, is never touched.
- Verification: `npm run typecheck` (apps\web-portal only; no shared-schema change this version), `node scripts/check-code-health.cjs`, `node scripts\build-cloud.cjs`; then push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V71. In the registry: the Filters button opens a small dropdown instead of the wide band, the list below does not move; hover the two section labels to see the AND and top-to-bottom explanations; build the same advanced filter as before (e.g. Criticality equals Critical, or, Status contains Repair) and confirm all three views still filter identically with the live counter while filtering and nothing extra when idle; the popover closes when the button is clicked again. SQL paste (after the deploy): run scripts/supabase-v70-1-local-equipment-codes.sql in the Supabase SQL editor, confirm the notices report codes per site, then reload the portal: the Local Code column shows codes like E-1_CHIL1 with children E-1_CHIL1_P1 / E-1_CHIL1_FT1, quick search and global search find them by prefix, and the mobile app shows them after its next sync. `PLATFORM_VERSION` bumped to V71 (Section numbering: 121 = V71). No mobile code changed, mobile stays V35.

## 122. V72 Filter Popover Layout Fix + Loud Active-Filter Indicator
- Problem (user report after V71 live use, screenshot): (a) the filter popover is "not fully visible": with a field filter added, the row showed only the "Local Equipment Code" select - the select took its full natural width, and because the value input had min-w-0 flex-1 it collapsed to zero width before flex-wrap could wrap anything, so the "contains" label, the input and the remove button effectively disappeared; (b) while filters are active the user must be reminded loudly, with a symbol, so nobody forgets a filter is hiding equipment.
- Layout fix (components/modules/equipment/EquipmentFilterPanel.tsx): every select in the popover now has a fixed width and shrink-0 (field filter field w-44, advanced field w-40, operator w-32, and/or connector w-14), the value inputs keep a guaranteed minimum width (INPUT_CLASS min-w-[5rem] instead of min-w-0), the "contains" label and the remove buttons are shrink-0, and the popover widened from 28rem to 34rem (still capped by the viewport). On narrow screens rows now genuinely wrap instead of collapsing, and every part of a row stays visible and usable.
- Loud active-filter indicator (same file): while any filter is on (search, status, field rows or advanced conditions), the Filters button turns solid blue with white text and reads "⚑ Filters (n)" instead of the quiet white "⚙ Filters". Additionally an amber strip (border-amber-400 bg-amber-100) renders under the toolbar row in all three registry views via basis-full: "⚑ N filters active: showing X of Y equipment" plus a "Clear all filters" button that clears the search box, statuses, field rows and advanced conditions in one click. The strip stays visible whether the popover is open or closed, so the active state is obvious at all times; it disappears completely when no filter is on, keeping the idle UI discreet. The in-popover quiet footer (match count + Clear that keeps the search box) is unchanged.
- Verification: `npm run typecheck` (apps\web-portal only; no shared-schema change), `node scripts/check-code-health.cjs`, `node scripts\build-cloud.cjs`; then push, wait ~5 min, hard refresh, confirm the sidebar shows Enterprise Edition · V72. Open the Filters popover and add a field filter: the field select, "contains", the value input and the × button are all visible in one row, and the popover never eats them; add an advanced condition: field, operator, value and × all visible. With any filter on: button is solid blue "⚑ Filters (n)" and the amber strip shows the counts in tree, location and flat views even with the popover closed; "Clear all filters" empties everything including the search box and the strip and highlight disappear. `PLATFORM_VERSION` bumped to V72 (Section numbering: 122 = V72). No SQL, no mobile change, mobile stays V35.

## 123. V73 Equipment Structure Kits + Registry Layout Follow-Ups
- Problem (user report after V72 live use, screenshots): (a) the generic demo trio produced rows like "Diesel Generator SubEquipment" with local code S01-BL-111_GEN1_GEN1; the user wants a domain-correct equipment tree, e.g. the diesel generator with Gas pump (Gas meter, Gas filter), Cooling (Thermometer), Oil pump (Oil filter), and the same quality for all systems; (b) the table headers scroll out of view; (c) the details panel always takes half the width with no way to squeeze it, and the left list cannot scroll horizontally.
- Equipment kits (apps/web-portal/lib/section20-seed.ts): new systemKits table defines, for each of the 16 systems, a small kit of subequipment and components with short code abbreviations. CHIL: Compressor/Oil filter, Condenser/Condenser fan, Evaporator/Refrigerant filter, Chilled water pump/Flow meter. GEN: Gas pump/Gas meter+Gas filter, Cooling/Thermometer, Oil pump/Oil filter. UPS: Battery bank/Battery monitor, Inverter/Cooling fan, Static bypass. FDMP: Actuator/Position sensor, Blade set. AHU: Supply fan/Vibration sensor, Filter stage/Pre-filter+Final filter, Heating coil/Control valve, Cooling coil/Temperature sensor. RDRN: Drain grate, Downpipe/Leaf filter. CRAN: Hoist winch/Brake, Trolley drive/Drive motor, Crane control panel. KEXT: Extraction fan/Fan motor, Grease filter, Extraction duct. LIFT: Drive motor, Door operator/Door sensor, Safety gear. WPUMP: Pump set/Pressure sensor+Flow meter, Pressure vessel. CLEAN: Scrubber dryer/Brush motor, Wet vacuum. ELGT: Central battery/Battery monitor, Luminaire circuit. CAIR: Air end, Air dryer/Auto drain valve, Receiver tank/Pressure gauge. SITE: Site transformer, Site distribution/Meter. BOIL: Burner/Gas valve, Circulation pump, Expansion vessel. FOIL: Storage tank/Level gauge, Transfer pump/Suction filter. Installation rows keep their stable EquipmentCode and plain name ("Chiller", "Diesel Generator"; the family ladder lookup still matches), local code [building]_[TYPE]1; the first sub and first component reuse the old generic codes so historical references keep resolving; further rows get fresh 9000xx codes; child codes append the sub and component abbreviations, e.g. S01-BL-111_GEN1_PUMP_MET.
- Live database restructure (Addendum scripts/supabase-v70-2-equipment-tree-restructure.sql, belongs to Section 120, no new section number): recognises every installation by its English or local name (diesel, UPS/USV, fire damper, chiller, cleanroom/AHU, roof drain, crane, kitchen, lift, water pump, cleaning, emergency, compressor, site installation, boiler, fuel oil, in English, German, Dutch and Italian), renames it (drops the "Installation" suffix), numbers kits per building ([building]_[TYPE][seq]), maps the existing sub/component rows onto kit slots by level and stable order (EquipmentCode, Status, Manufacturer and activity history preserved), inserts missing kit rows with fresh fully-numeric codes, leaves unrecognised installations and hand-built trees of more than 3 rows completely untouched, deletes nothing, and bumps the per-site revision so every client refetches. Safe to run twice.
- Registry layout (components/modules/EquipmentRegistry.tsx): the tree and location view headers are sticky (top-0 z-20), the flat table keeps its sticky header row inside a scroll viewport, all three views scroll horizontally in a bounded container, and a drag handle between list and details resizes the split (pointer capture, 15 to 85 percent clamp, persisted in localStorage as cafm-equipment-split-v1, default 50 percent); the left column width follows the stored split while an item is selected.
- Verification: `npm run typecheck` (apps\web-portal only; no shared-schema change), `node scripts/check-code-health.cjs`, `node scripts\\build-cloud.cjs`; push, wait ~5 min, hard refresh, sidebar shows Enterprise Edition · V73; then paste supabase-v70-2 SQL in the Supabase SQL editor and Run (per-site notices list installations restructured, rows renamed, rows added); reload, open Equipment tree: the diesel generator shows Gas pump, Cooling, Oil pump with codes S01-BL-111_GEN1_PUMP, _COOL, _OPUMP and children _PUMP_MET, _PUMP_FIL, _COOL_TEMP, _OPUMP_FIL. `PLATFORM_VERSION` bumped to V73 (Section numbering: 123 = V73). No mobile change, mobile stays V35.

## 124. V74 Deeper Equipment Kits + Flat Table Fits the Panel
- Problem (user report after V73 live use, screenshot of the flat table): (a) in the flat table the columns beyond Criticality were cut off on the right, so their per-column filter inputs were invisible, and horizontal scrolling was effectively unusable (the horizontal scrollbar sits at the bottom of the table viewport, below the visible screen area, and the mouse wheel scrolls vertically); (b) the trees are now domain-correct but too shallow for realistic demos: the user wants more subequipment and components per installation.
- Flat table fits the panel (components/common/TableColumns.tsx, shared by every registry using OverviewTable): the table now always fills 100 percent of the available width instead of using fixed pixel column widths whose sum (11 visible equipment columns at 150 px = 1650 px) overflowed the panel. Column sizes stay stored in pixels (per-table localStorage preference) but render as relative percentage shares of their sum, so the header row, the per-column filter row and every column are fully visible at any panel width; dragging a column resize handle or reordering/hiding columns via the Columns menu just shifts the shares. The sticky header (when viewportClassName is passed) and the overflow-auto viewport are unchanged, so vertical scrolling and the fixed-height region behave as in Section 123. Tree and location views already adapt (minmax grid columns) and are unchanged.
- Deeper kits (apps/web-portal/lib/section20-seed.ts, systemKits extended in place, new rows appended after existing ones so code reuse and codes stay stable): every one of the 16 systems now carries 4 to 8 subequipment rows with their own components. CHIL gains Oil separator and Control panel (Controller). GEN gains Fuel tank (Level gauge), Starter battery (Battery monitor), Control panel (Relay) and Exhaust muffler. UPS gains Rectifier (Fuse) and Distribution board (Breaker). FDMP gains Frame and Fusible link. AHU gains Return fan (Fan motor), Humidifier (Steam valve), Damper set (Actuator) and Heat recovery wheel. RDRN gains Gully trap and Rain gutter. CRAN gains Hook block and Limit switch. KEXT gains Fire damper and Carbon filter. LIFT gains Guide rails, Rope sheave, Counterweight and Buffer. WPUMP gains Booster panel (Controller), Suction manifold (Strainer) and Non-return valve. CLEAN gains Floor polisher and Pressure washer. ELGT gains Exit signage and Test switch. CAIR gains Aftercooler, Line filter and Condensate trap. SITE gains Site lighting (Photocell) and Site gate (Gate motor). BOIL gains Flue system, Dosing pump and Low-water cutoff. FOIL gains Day tank (Level switch) and Bund alarm. Kit contents verified identical between the seed and the SQL catalogue by an extracted-sequence diff (129 slots: 85 subequipment + 44 component rows).
- Live database expansion (Addendum scripts/supabase-v70-3-equipment-kit-expansion.sql, belongs to Section 120, no new section number): requires V70.2 to have run. For every installation it recomputes the same [building]_[TYPE][seq] code V70.2 assigned and processes only installations whose current local code already equals it (unrecognised or hand-built trees stay untouched, counted in a skip notice). Each of the 129 kit slots resolves to its expected local code chain; a slot whose row already exists is only recorded as the parent for nested slots, a missing slot is INSERTed with a fresh fully-numeric code (max+1), the installation's Category/Trade/Room/Building, Status In Service, Manufacturer Campus Systems, one activity log entry, and parent = installation (SUB) or the parent slot's row (COMP, parents always processed before children). Existing rows are never renamed, moved or deleted; EquipmentCodes never change; the per-site revision is bumped and per-site notices report installations expanded and rows added. Safe to run twice.
- Verification: `npm run typecheck` (apps\\web-portal only; no shared-schema change), `node scripts/check-code-health.cjs`, `node scripts\\build-cloud.cjs`; push, wait ~5 min, hard refresh, sidebar shows Enterprise Edition · V74; flat table now shows all columns including the filter row at any panel width (squeeze the split to check); then paste supabase-v70-3 SQL in the Supabase SQL editor and Run (expect Success plus per-site notices; skipped installations should be 0 on the demo sites); hard refresh and expand the diesel generator: Gas pump (Gas meter, Gas filter), Cooling (Thermometer), Oil pump (Oil filter), Fuel tank (Level gauge), Starter battery (Battery monitor), Control panel (Relay), Exhaust muffler, with codes S01-BL-111_GEN1_PUMP_MET etc. `PLATFORM_VERSION` bumped to V74 (Section numbering: 124 = V74). No mobile change, mobile stays V35.

## 125. V75 Sequential Equipment Codes + Flat Table Sorting and Filter Placement
- Problem (user report after V74 live use, screenshots of the flat table and tree): (a) the new kit rows inserted by the V70.2/V70.3 SQL scripts carry huge EQ IDs like 9047930756 instead of continuing the site's small sequence (the demo rows are 0000000001..0000000048): the insert logic used "max fully-numeric code + 1" and a pre-existing real-asset code of about 9047930755 hijacked it, which also made the new rows look wrong and easy to overlook; (b) the flat table has no useful default order: an installation and its subequipment and components are scattered across the list; (c) the Gear Filters dropdown sits mid-toolbar between the Status dropdown and the view controls, and its position differs per view; the user wants it at one fixed spot right after the view switcher (Equipment Tree / Location Tree / Flat Table), before the search box, in every view (marked in red on his screenshot).
- Sequential codes in the seed (apps/web-portal/lib/section20-seed.ts): every site now occupies one contiguous numeric block instead of giving extra kit rows 9000xx codes. The block is 48 trio rows (16 systems x 3, unchanged positions: base = (siteTag - 1) * block + i * 3) followed by the 97 extra kit rows (129 kit slots minus the 32 that reuse the trio codes), so site 01 uses 0000000001..0000000145, site 02 continues at 0000000146 and so on; a fresh reset produces EQ IDs like 0000000049, 0000000050 in creation order. The block size is computed from systemKits, not hardcoded.
- Live database renumber (Addendum scripts/supabase-v70-4-equipment-code-renumber.sql, belongs to Section 120, no new section number): per site, renumbers ONLY the rows the kit scripts inserted (signature: fully-numeric 10-digit code >= 9000000000, not an installation, has a parent, Manufacturer Campus Systems, seeded registration activity text; demo trio rows and real BIM assets never match) to the next small code in creation order (seq, then old code), starting right after the site's largest small numeric code. Children's ParentEquipmentCode references follow their renamed parent automatically (parents were inserted first, so they are renamed first while children still carry the old parent code). Work request payload references (data EquipmentCodes arrays) and PM schedule references (equipment_code and target_key mirrors, data equipmentCode and EquipmentCodes) are rewritten as a safety net; the seeded references point at installations, which keep their codes, so normally nothing matches. The per-site revision is bumped and per-site notices report the renumbered counts. Safe to run twice (second pass finds no matching big codes).
- Flat table default sort (components/modules/EquipmentRegistry.tsx): the flat list is sorted by Local Equipment Code (then EQ ID), so every installation sits together with its subequipment and components, e.g. all S01-BL-111_GEN1_* rows in one block; rows without a local code sort last. The column label was renamed from "Local Code" to "Local Equipment Code". Column-header click sorting (click a label, click again to reverse, third click clears) is unchanged and overrides the default order.
- Filter placement (components/modules/equipment/EquipmentFilterPanel.tsx + components/modules/EquipmentRegistry.tsx): the useEquipmentFilters hook now exposes the Gear Filters dropdown as a separate `toggle` element (toolbar keeps the search box, the status dropdown and the amber strip). The registry renders it in EVERY view right after the view switcher (Equipment Tree / Location Tree / Flat Table) and before the search box, so the button sits at one fixed easy-to-find spot instead of drifting to the far end of the toolbar (user request with a screenshot marking the spot next to the Flat Table button). The shared OverviewTable is untouched.
- Verification: `npm run typecheck` (apps\\web-portal only; no shared-schema change), `node scripts/check-code-health.cjs`, `node scripts\\build-cloud.cjs`; push, wait ~5 min, hard refresh, sidebar shows Enterprise Edition · V75; in all three views the ⚙ Filters button sits right after the view switcher and before the search box, and the flat table shows families clustered by Local Equipment Code; then paste supabase-v70-4 SQL in the Supabase SQL editor and Run (expect Success. No rows returned plus one notice per touched site, e.g. "V70.4 02-ESOC: 95 equipment codes renumbered"); hard refresh and open the flat table: the kit rows now show small sequential EQ IDs (0000000049, 0000000050, ...) and the diesel generator family reads S01-BL-111_GEN1, _GEN1_PUMP, _GEN1_PUMP_MET and so on. `PLATFORM_VERSION` bumped to V75 (Section numbering: 125 = V75). No mobile change, mobile stays V35.

## 126. V76 Equipment Associations (Shared Assets)
- Problem (user request after the V74/V75 equipment kit work): some assets physically serve several installations at once, for example one chilled-water pump feeding two chillers, or a generator backing up a whole switchboard. The strict parent-child hierarchy (installations, subequipment, components, one parent each, enforced by the shared equipment schema) cannot express that, so these relationships had no home in the register.
- New side collection (apps\\web-portal/lib/cafm-data.ts + apps\\web-portal/app/api/cafm-state/route.ts): `equipmentAssociations`, a many-to-many link list stored like the other blob collections (one cafm_blocks row per site, kind "equipmentAssociations"). Each entry: id, siteId, fromCode (the shared asset), toCode (the served asset), kind (fixed presets "serves", "feeds", "cools", "backsup"), optional note, createdBy, createdAt. No equipment row is touched, no parent changes, no new codes; the collection is declared in the strict API state schema so saves round-trip (the V59 lesson). No SQL migration is needed for the feature itself.
- Details panel (apps\\web-portal/components/modules/equipment/EquipmentAssociations.tsx + components/modules/EquipmentRegistry.tsx): a "Shared links (multiple installations)" card on the Hierarchy tab, under the Component Tree. It lists what the item serves (amber chips) and what links to it, each with an optional note, and offers an add form: pick the target equipment, pick the link kind, optional note, Add link. Duplicates, self-links and missing permissions (Manage Equipment) are rejected with a message; users without the permission see the links read-only.
- Work request popups: the FJ popup's Equipment group, the PM popup's Work request details Equipment group (components/modules/pm/PMDetailsPanel.tsx) and the LJ popup's Work Location & Equipment group show small amber badges for every shared link involving the request's equipment codes ("serves Chiller #1", "Diesel Generator #2 backs up this"). The badges render nothing when the site has no associations, so popups look exactly as before until links exist.
- Flat table: a new "Serves" column after Criticality shows the names of the equipment this row serves, so one scan reveals which shared asset keeps several installations running. The column behaves like every other column: resizable, hideable via the Columns menu, sortable by header click.
- Demo seed (apps\\web-portal/lib/demo-seed.ts): every fresh reset seeds four example links per site between EXISTING installations (no new rows, no code changes): Site Installation serves Chiller #1, Site Installation feeds Diesel Generator #1, Chiller #2 backs up Chiller #1, Chiller #1 cools Cleanroom AHU #1. Live sites keep whatever links the users create; the seed only flows into fresh resets.
- Rollback (guaranteed return to V75, user requirement): the feature is one commit plus one data kind. 1) git revert of the single V76 commit restores the app exactly as V75 shipped it (all surfaces gone). 2) scripts/supabase-v76-1-associations-rollback.sql deletes every 'equipmentAssociations' block from public.cafm_blocks and bumps the revision of each affected site so all clients refetch immediately; nothing else is touched. Idempotent: a second run reports "nothing to roll back". Run the app revert first, then the SQL, then a hard refresh.
- Verification: `npm run typecheck` (apps\\web-portal only; no shared-schema change), `node scripts/check-code-health.cjs`, `node scripts\\build-cloud.cjs`; commit V75 first if it is still uncommitted, then commit V76 separately ("V76 Section 126 equipment associations") so the revert is clean; push, deploy, sidebar shows Enterprise Edition · V76; open Equipment, select an installation, Hierarchy tab shows the Shared links card; add a link, then check the flat table Serves column and an FJ/PM/LJ popup of a request on that equipment. No production SQL needed for the feature. No mobile change, mobile stays V35.

## 127. V77 Shared Rows in the Equipment Tree
- Problem (user feedback after seeing V76 live): the shared-link card and badges are correct data-wise but the links feel "bolted on"; a pump serving two installations should be visible inside the tree itself, under both installations, clearly marked as a duplicate. The flat table should NOT duplicate rows.
- Tree change (components/modules/EquipmentRegistry.tsx): buildTreeRows now takes a sharedByTarget map (built from the equipmentAssociations of the active site, excluding links that merely repeat a real parent relation). After an open row's real children, every shared asset serving that row appears once more: a leaf row with a chain badge showing the link kind ("serves this", "backs up this"), an amber left border and background tone, a chain glyph instead of the expand arrow, and a tooltip explaining it is a duplicate whose home row sits under its own parent. Duplicate rows obey the same search/filter logic as the rest of the tree (hit()), cannot be expanded (their components live under their home row), and clicking one opens the real entry's details panel. Row keys use "<code>@shared:<parent>" so React can tell duplicates apart.
- Home-row badge: the real row of a shared asset carries an amber chain badge with the number of installations it serves ("⛓ 2"), tooltip "Shared asset: appears again under the installations it serves", so the duplication is noticeable from both sides.
- Unchanged on purpose: the flat table (one row per asset, the Serves column lists the served names), the location tree (one row per asset in its room), the hierarchy rules (every subequipment still has exactly one parent; associations never move a parent), the details panel card (Hierarchy tab, add/remove links), the WR popup badges and the API schema. No SQL, no data change: V76 links render the new rows immediately.
- Rollback: same recipe as Section 126 (revert the commit, optionally run scripts/supabase-v76-1-associations-rollback.sql to also drop the data).
- Verification: `npm run typecheck` (apps\\web-portal only), `node scripts/check-code-health.cjs`, `node scripts\\build-cloud.cjs`; commit "V77 Section 127 shared rows in equipment tree"; push, deploy, sidebar shows V77; in the Equipment Tree open an installation that a shared asset serves: the duplicate row appears under it with the chain badge; the home row shows the ⛗ count badge; the flat table still shows the asset exactly once. `PLATFORM_VERSION` bumped to V77 (Section 127 = V77). No mobile change, mobile stays V35.

## 128. V78 Association Polish and Graph Explorer
- Remove confirmation (components/modules/equipment/EquipmentAssociations.tsx): clicking "✕ remove" now always asks first, via a confirm dialog that spells out which link goes away (both directions) and includes its note. The button itself stays limited to users with the Manage Equipment permission, and the remove action re-checks the permission internally (both levels were already in place since V76; the confirm is the only addition).
- Clickable links (same file): every association chip in the details panel and every badge in the FJ/PM/LJ work request popups is now a button that opens the linked equipment's details. In the details panel it opens in place (the panel's own onSelect, no page reload); inside the popups it deep-links to the Equipment page with the target preselected (/equipment?eq=<code>), the same route the global search uses. Tooltips say "Click to open this equipment".
- Graph explorer (NEW components/modules/equipment/EquipmentHierarchyExplorer.tsx + components/modules/EquipmentRegistry.tsx): a fourth view "🧭 Explorer" next to Equipment Tree / Location Tree / Flat Table, in the same left pane with the details panel still on the right. It is an MS Teams-style centered graph: the current equipment sits in the middle (blue highlight), its parent chain above (up to 3 levels shown, more collapsed into an ellipsis note), its children below with hand-drawn CSS connector lines (vertical stubs plus a horizontal bus computed from fixed node widths, no chart library), and its shared links as amber chips ("⛓ serves X", "X backs up this"). Clicking ANY node or chip re-centers the explorer on that equipment, so the whole structure can be walked step by step, exactly like clicking through people in an org chart. With nothing selected it offers the site's installations as starting points. Expand All / Collapse All are hidden in this view; the search toolbar stays but does not filter the explorer (picking a row elsewhere also re-centers it). Managing links still happens on the Hierarchy tab of the details panel.
- Unchanged: the data model (no new schema, no SQL, no data change; V76 links render everything immediately), the tree views, the flat table, the API. No mobile change, mobile stays V35.
- Verification: `npm run typecheck` (apps\\web-portal only), `node scripts/check-code-health.cjs`, `node scripts\\build-cloud.cjs`; commit "V78 Section 128 association polish and graph explorer"; push, deploy, sidebar shows V78; in Equipment switch to 🧭 Explorer: click an installation, then walk down into a component by clicking its child node; click a shared amber chip and confirm the explorer centers on the shared asset; try "✕ remove" on a link and confirm the confirmation dialog appears; click a badge inside an FJ/PM/LJ popup and confirm it opens the Equipment page with that item selected. `PLATFORM_VERSION` bumped to V78 (Section 128 = V78).

## 129. V79 Export Views to Excel
- Problem (user request): after filtering equipment down to a small set he wants to hand the result to someone else, and the same need exists for the work request queues (PM, FJ, LJ) and the Locations lists. The export must produce a real Excel file with rather plain content.
- Shared helper (NEW apps\\web-portal/lib/export-excel.ts): exportRowsToExcel(fileName, sheetName, columns, rows) builds a single-sheet .xlsx with the xlsx library that already powers the import/export templates (no new dependency): one header row with the column labels, then one row per record with plain text (or number) cells, no styling, no formulas, so the file opens everywhere and stays small. XLSX.writeFile triggers the browser download, the same mechanism downloadTemplate already uses.
- Equipment Registry (components/modules/EquipmentRegistry.tsx): a "⬇ Excel" button at the end of the toolbar (every view: Equipment Tree, Location Tree, Flat Table, Explorer) exports the currently filtered equipment set, one row per asset, with all registry columns in flat-table order: EQ ID, Local Equipment Code, Name, Local name, Category, Hierarchy Level, Parent, Building, Floor, Room, Status, Criticality, Serves. Respects the ⚙ Filters advanced filter, the search box and the status dropdown; the file is equipment.xlsx. Shared duplicate rows from Section 127 are never exported twice: the file always contains one row per asset.
- Work request queues (components/modules/WRDataGrid.tsx): a "⬇ Excel" button next to the Columns menu on the PM, FJ and LJ queues (the grid behind /preventive-maintenance, /fast-jobs, /long-jobs) exports exactly the current view: the columns the user has kept visible (Columns menu), their order, the per-column filter inputs, the dispute view mode and the sort are all respected; collapsed LJ groups are not exported. Cells use the same plain text the grid displays. Files: work-requests-PM.xlsx, work-requests-FJ.xlsx, work-requests-LJ.xlsx.
- Locations (components/common/TableColumns.tsx + components/modules/locations/LocationsWorkbench.tsx): the shared OverviewTable gained an optional exportName prop; when set, a "⬇ Excel" button appears in the table header row next to the "N shown" counter and exports the filtered rows with the visible columns (hidden columns, the filter row and the sort respected). The three Locations tables pass it: locations-buildings.xlsx, locations-floors.xlsx, locations-rooms.xlsx. Any other OverviewTable stays unchanged unless the prop is added.
- No schema, no SQL, no data change; purely client-side. No mobile change, mobile stays V35.
- Verification: `npm run typecheck` (apps\\web-portal only), `node scripts/check-code-health.cjs`, `node scripts\\build-cloud.cjs`; commit "V79 Section 129 export views to excel"; push, deploy, sidebar shows V79; on Equipment filter down to the chillers and generators (Section 128 test) and click ⬇ Excel: the downloaded file opens in Excel with a header row and exactly the filtered assets, one row each; open Fast Jobs, filter the Description column, click ⬇ Excel and confirm only the filtered rows with the visible columns appear; on Locations switch to Rooms, hide a column, click ⬇ Excel and confirm the hidden column is absent. `PLATFORM_VERSION` bumped to V79 (Section 129 = V79).

## 130. V80 Excel Export Polish (Bold Header + Frozen Top Row)
- Problem (user request for the next update): the V79 exports are plain on purpose, but the header row should stand out (bold) and stay visible while scrolling long lists (freeze top row).
- Why the library could not do it: the project's xlsx package is the SheetJS Community Edition; cell styles and freeze panes are Pro-only features there. Writing them through it is not possible.
- New generator (apps\\web-portal/lib/export-excel.ts rewritten): exportRowsToExcel keeps its exact signature and behavior, but now builds the .xlsx itself with a small dependency-free generator: CRC32, a ZIP writer with STORED entries (no compression needed), and six minimal parts ([Content_Types].xml, package rels, workbook, workbook rels, styles, sheet). styles.xml carries one extra cell format: bold Calibri for the header cells (s="1"); sheet1.xml carries a frozen pane (ySplit=1, topLeftCell A2) and inline strings for the cells, numbers stay numeric. No external library involved anymore for the export path; bulk-import templates keep using the xlsx package unchanged. The output was verified with openpyxl before shipping: all cell values read back exactly (including XML-special characters like &, <, >, quotes), the header row reads bold and the sheet reports freeze_panes A2.
- All three V79 surfaces benefit automatically because they share the helper: the Equipment Registry toolbar button (equipment.xlsx), the PM/FJ/LJ queue buttons (work-requests-PM/FJ/LJ.xlsx) and the Locations tables (locations-buildings/floors/rooms.xlsx).
- No schema, no SQL, no data change; purely client-side. No mobile change, mobile stays V35.
- Verification: `npm run typecheck` (apps\\web-portal only), `node scripts/check-code-health.cjs`, `node scripts\\build-cloud.cjs`; commit "V80 Section 130 excel export bold header and freeze panes"; push, deploy, sidebar shows V80; export the filtered equipment list and open the file in Excel: the header row is bold and stays visible when scrolling down, everything else looks and sorts exactly as before. `PLATFORM_VERSION` bumped to V80 (Section 130 = V80).

## 131. V81 People & Permissions Page Restructure
- Problem (user request, "big think"): the People & Permissions page (/admin/rbac) had grown to 7 tabs, several hiding nested sub-view toggles; the onboarding queue existed as a tab AND a badge AND a button; trade Main/Deputy assignments and the LJ Stage Matrix were split across tabs; the Person Permission Exceptions tab was still labeled "(Brainstorm)"; and the numbered "1., 2., ..." labels went stale whenever anything moved. User decisions: four tabs (Governance split into LJ Stages and Teams), keep the legacy login-accounts block as the collapsed block, fold Exceptions into Roles & Permissions.
- New structure (components/modules/long-jobs/RBACDashboard.tsx): four tabs without numbering: (1) People Directory: the Onboarding Queue moved in as a section at the top (badge with pending count, queue inline, empty-state sentence when nothing is pending), the "+ Onboard New Person" button and the directory table stay; (2) Roles & Permissions: five FLAT sub-views in one button row: FM People & Access (multi-site admin cards, FM staff table, the collapsed "Login accounts & legacy site access" details block unchanged), Trades: Main & Deputy (trade table + TradeManagerAssignments), Feature Permissions (FeaturePermissionMatrix), Operational Capabilities (UserAccessMatrix) and Exceptions (PersonPermissionExceptions, no longer labeled Brainstorm); (3) LJ Stage Matrix (LJRoleActionMatrix); (4) Teams & Notices (StakeholderCatalogSection). The old nested toggles (FM People/Trades inside FM Roles, modules/operations inside Capabilities) are gone: one sub-view row, one visible panel at a time.
- Compatibility: the pending onboarding badge moved from the separate queue tab to the People Directory tab. Legacy ?tab= ids keep redirecting to the closest new tab: users and onboarding -> directory; features, trade-managers, fm-roles, capabilities and exceptions -> roles; stages and teams were already valid. /site-role-assignments still redirects to ?tab=fm-roles, which now lands on Roles & Permissions (default sub-view). All underlying components are unchanged; only the dashboard composition moved.
- No schema, no SQL, no data change. No mobile change, mobile stays V35.
- Verification: `npm run typecheck` (apps\\web-portal only), `node scripts/check-code-health.cjs`, `node scripts\\build-cloud.cjs`; commit "V81 Section 131 people and permissions page restructure"; push, deploy, sidebar shows V81; open People & Permissions: exactly four tabs; People Directory shows the Onboarding Queue on top and the pending badge in the tab; Roles & Permissions shows the five sub-views and switching them swaps the panel without nesting; visiting /admin/rbac?tab=exceptions lands on Roles & Permissions with the Exceptions sub-view. `PLATFORM_VERSION` bumped to V81 (Section 131 = V81).

## 132. V82 Trades Assignments Table Like Equipment
- Problem (user request): the Long Job Main / Deputy Managers by Trade table (People & Permissions > Roles & Permissions > Trades: Main & Deputy, components/modules/TradeManagerAssignments.tsx) should work exactly like the Equipment Registry: filter the same way (per-column header filter, the advanced and/or Filters popover), open a details panel on the right side when a row is clicked (column headers always visible, the details stay visible even when the 100th row is selected), plus the Excel export.
- Table (rewritten around the shared OverviewTable): per-column header filter row, column show/hide/reorder/resize menu (Columns), column-header sorting (click a label, click again to reverse), sticky headers inside the scrolling viewport, built-in "N shown" counter and the V79/V80 Excel export button (trade-assignments.xlsx: visible columns, header filters and sort respected). Columns: Site, Person, Role, Role code, Trade, Level, Receive Notifications, Assignment ID; role code and assignment ID start hidden (OverviewTable gained an optional defaultVisibleIds prop, backward-compatible: every existing OverviewTable call is unchanged).
- Filters (NEW lib/assignment-filters.ts + NEW components/modules/long-jobs/AssignmentFilters.tsx): the V70/V71/V72 Equipment filter experience mirrored for assignments: a quick search box (person, site, role, trade, level), the ⚙ Filters dropdown with per-field "contains" rows and the advanced AND/OR condition list (all assignment fields are text, so every field offers the text operators; rows evaluate top to bottom, e.g. A or B and C means (A or B) and C, empty rows are ignored), the blue-flag button state with the active count and the amber strip with the live match count and Clear-all. The old six-dropdown filter card is gone; the Site dropdown stays in the toolbar.
- Details panel (row click): opens on the right side like Equipment; the list and the details each scroll on their own (lg:h-[calc(100vh-14rem)]) with the column headers staying visible, so a selection made deep down the table keeps the details visible at the top of the right pane. Below lg the details stack under the list and the view jumps to them. The panel shows site, trade, level, assignment ID, the notification switch, and the actions that moved out of the table: Edit (opens the unchanged Add/Edit form modal), notification toggle and Delete (now with a window.confirm that spells out the assignment, the V78 pattern), plus "Other assignments for this person" as clickable rows to jump between a person's assignments. The Add Assignment button and the governance checks are unchanged.
- No schema, no SQL, no data change; purely client-side. No mobile change, mobile stays V35.
- Verification: `npm run typecheck` (apps\\web-portal only), `node scripts/check-code-health.cjs`, `node scripts\\build-cloud.cjs`; commit "V82 Section 132 trades assignments table like equipment"; push, deploy, sidebar shows V82; in Trades: Main & Deputy: type in a column header filter, build an and/or filter in ⚙ Filters, click a row and confirm the details open on the right and stay visible while scrolling to a row far down; edit and delete from the details panel; click ⬇ Excel and open the file (bold header, frozen top row, exactly the shown rows/columns). `PLATFORM_VERSION` bumped to V82 (Section 132 = V82).

## 133. V83 CAD Plans: 2D Drawing Upload and Overlay
- Problem (user request): CAFM should accept 2D CAD plans (drawings) and the workflow must be as user friendly as possible. User decisions (ask_user_question): files in a Supabase Storage bucket named "cad-plans" (survives Render redeploys); upload/manage only on the Floor Plans page; the drawing renders UNDER the existing room overlays with an on/off toggle and opacity slider; V83 scope accepts DXF, PDF and PNG/JPG and includes the align tool.
- Architecture: plan FILES never ride the synced state blob (it syncs every few seconds; megabytes would choke it). Only small metadata rides the state as new blob kinds `cadPlans` and `cadPlanAuditLog` (declared in the strict stateSchema in app/api/cafm-state/route.ts, V59/V76 lesson; generic cafm_blocks storage means no SQL migration, and the V83 SQL script is only documentation/fallback). Files go to the public Supabase Storage bucket "cad-plans" through the new multipart route app/api/cad-plans/route.ts (POST, zod-validated ids, extension allow-list, 25 MB cap, DWG rejected with the AutoCAD Save-As-DXF recipe, binary DXF rejected with a re-save-as-ASCII message, auto-ensures the bucket with "Prefer: resolution=ignore-duplicates", uploads with the service role key, returns storagePath + publicUrl + sizeBytes).
- DXF rendering, zero dependencies (V80 style): lib/dxf-render.ts parses ASCII DXF in the browser, scales $INSUNITS (in/ft/mm/cm/m) to metres, keeps y-up coordinates (the same convention as the room extraction, so a drawing aligns with rooms extracted from the same file exactly, by construction), reads the LAYER table (ACI colours 1-9), BLOCKS (base points, nesting depth 4) and ENTITIES. Supported: LINE, LWPOLYLINE, POLYLINE+VERTEX runs, CIRCLE, ARC, ELLIPSE, TEXT, MTEXT (format codes stripped, XML-escaped, 120 char cap), SOLID/TRACE, LEADER, SPLINE (control-point approximation, reported) and INSERT (position/scale/rotation). Curves are sampled as polylines; skipped entity types are reported as counts, never fatal. Verified in a sandbox harness: bounds, unit scaling, closed polylines, arc/circle sampling, rotated text, MTEXT chunk order (code 3 chunks then code 1), ellipse ratio, block INSERT transforms with nested POLYLINE, unknown-block reporting, binary DXF rejection.
- Overlay: components/modules/plans/CadPlanLayer.tsx renders inside the viewer pan/zoom group before the room polygons; DXF via a shared parse cache (module Map keyed by plan id) and dangerouslySetInnerHTML with translate/scale/opacity from the plan transform; PNG/JPG fit the floor bounding box via an SVG image; PDF cannot be embedded in SVG so the manager shows an "Open plan" link instead.
- Manager: components/modules/plans/CadPlanManager.tsx adds a "Plan" button next to the existing Upload DXF button (that button, room/desk extraction, is unchanged; a hint in the panel explains the difference). Dropdown panel: drag and drop or browse upload, upload status with DXF entity count and unit name, plan info (name, size, format, uploader, date), Show plan checkbox, opacity slider (10-100%), Align plan (disabled for PDF), Replace plan, history list of superseded plans. Every floor keeps the newest plan active; replacing marks the previous plan superseded (files are kept).
- Align tool: transform { offsetX, offsetY, scale } per plan, stored in the metadata and audited ("uploaded", "aligned" actions). While aligning, a transparent capture div over the canvas turns dragging into metre deltas (viewBox width / (client width x zoom level)), and the panel offers -5%/+5% scale steps, Reset, Save position (writes via setData, auto-syncs) and Cancel. FloorPlanViewer.tsx (403 -> 471 lines) gained only small edits: shared overlay state, the active-plan lookup, the drag handlers and the two component insertions.
- Verification: `npm run typecheck` (apps\web-portal only), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`; commit "V83 Section 133 cad plans accept and overlay"; push, deploy, sidebar shows V83; on Floor Plans: Plan button, upload a DXF (drawing appears under the rooms, aligned), toggle Show plan and opacity, Align (drag on canvas, +/- scale, Save), upload a PNG (image fits the floor, align it), upload a PDF (Open link works), drop a DWG (recipe message), check the history list after replacing.

## Section 134 — V84: Real CAD layer support, extraction notes and Auto-fit

- Problem: Gregor's real Revit export ("02-S_V1 - Floor Plan - Basement.dxf", INSUNITS=4 mm, 835 KB) found no rooms. Architectural exports keep walls as LINE entities on layers like L-SITE-WALL / S-STRS / A-AREA and label rooms with MTEXT codes that start with a dash (-101 ... -140); the old parser only accepted closed polylines on four hard-coded layers and TEXT labels, and room codes could not start with a dash.
- Pass 1 (unchanged in spirit): closed room polylines on boundary layers (known list + ROOM/RAUM/SPC/AREA/RM keyword match, auto-detect the richest polyline layer as fallback); MTEXT labels accepted; unsuitable boundaries are skipped with a note instead of failing the file; duplicate codes get a suffix.
- Pass 2 (new, lib/cad-dxf-fallback.ts): when no room polylines exist, build a planar graph from LINE and LWPOLYLINE segments on wall-like layers (WALL/SITE/STRS/MBND/AREA/ROOM/RAUM/SPC/RM/FLOR/SLAB, excluding annotation layers ANNO/NOTE/IDEN/TEXT/DIM/HATCH/PATT/SYMB/TITLE/GRID/AXIS). Steps: close collinear door gaps 0.02..1.3 m, dedupe (0.1 mm node keys), split segments at crossings and T-junctions, walk every directed edge's left face, keep bounded faces 1..5000 m2 with min bbox side >= 0.5 m and elongation <= 8, then match room-code labels: point-in-polygon choosing the smallest containing face, one face = one room, nearest-ring fallback below 0.9 m (reported), unmatched labels reported in notes.
- Validation: the algorithm was verified against the real file's extracted wall data (511 segments + 31 labels): 29 of 31 rooms with correct areas (-106 and -128 both 22.5 m2); -125 has no drawn walls in any layer and -133's tag hangs inside the 0.1 m wall band, both are skipped and reported in notes; existing rooms are upserted by code, so skipped codes keep their current polygons.
- API route (app/api/cad-parse/route.ts): when the local Python service answers "No room boundaries", the route now falls back to the TS engine instead of returning 422; on Render the TS engine already ran. services/cad-bim-parser/src/portal_extract.py boundary list was extended minimally (Q-SPCQ, A-AREA, ROOMS, ROOM, RAUM) for local parity.
- UI: CadUpload.tsx resultSchema accepts `notes` (string array) and appends them to the success message, so "Imported 29 rooms; 0 desks extracted. Room outlines derived from wall layers: ... Room -125 had no closed outline and was skipped." is visible in the app.
- Auto-fit (CadPlanManager.tsx + FloorPlanViewer.tsx): the viewer passes the room bounding box (viewBox) to the manager; the align panel gains an Auto-fit button that scales the whole drawing to cover the rooms and centres it (DXF via the cached render bounds; PNG/JPG reset to the fitted default). A DXF whose rooms were extracted from the same file already lines up exactly with no alignment, because the overlay and the rooms share coordinates by construction.
- Files: lib/cad-dxf-fallback.ts (222 -> 546 lines), app/api/cad-parse/route.ts (74 -> 77), components/modules/CadUpload.tsx (116 -> 118), components/modules/plans/CadPlanManager.tsx (272 -> 306), components/modules/FloorPlanViewer.tsx (471 -> 472), lib/platform-version.ts V84; Gregor's sample files moved to samples/cad (repo test fixtures).
- Verification: `npm run typecheck` (apps\web-portal only), `node scripts/check-code-health.cjs`, `node scripts/build-cloud.cjs`; commit "V84 Section 134 real cad layer support and auto fit"; push, deploy, sidebar shows V84; on Locations upload the basement DXF: expect about 29 rooms with codes -101..-140 (minus -125, -133) and notes explaining what was matched or skipped; on Floor Plans upload the same DXF as a plan: the drawing sits under the rooms without manual alignment; Auto-fit, drag and Save still work for drawings from other sources.

## Section 135 — V85: AutoCAD Architecture room outlines, unit auto-detection and area-code claiming

- Problem: Gregor's real AutoCAD export ("F_02-S_01_GEN_P.dxf", 4.2 MB) declares INSUNITS=6 (metres) in the header while every coordinate is a millimetre number, so the old pass 1 scaled rooms 1,000x too large; its room outlines on layer RM$ touch themselves (door notches traced out-and-back, shafts traced inline) and were rejected as self-intersecting; and its room texts include area labels ("24.52m2") that the code matcher could treat as room codes.
- Unit auto-detection (lib/cad-dxf-fallback.ts): after parsing the ENTITIES section, the drawing's raw bounding box is compared with the header unit; when the span is implausible (< 0.5 m or > 3000 m) the scale is re-picked from millimetres/centimetres/feet/inches/metres so the span becomes plausible, and a note explains the override ("DXF header says metres but the drawing spans 63.8 m; treating coordinates as millimetres").
- Ring cleanup (new lib/cad-geometry.ts, 110 lines): dedupeRingPoints removes consecutive duplicate points (1 mm eps); splitAtRepeatedVertices splits rings at repeated vertices into simple loops (backtracked door-notch spikes fall out as degenerate loops the caller drops); groupLoops makes the largest loop the room and loops inside it holes (hole area is subtracted; labels inside holes do not match). contains/polygonArea/isSelfIntersecting moved there unchanged.
- Labels: texts matching ^\d+([.,]\d+)?M2$ (uppercased "24.52M2") are never room codes; their numeric value is kept as an area label. After the main pass, a room with no enclosed code label claims an unused code when exactly one unused code's nearest drawn area label matches the room's area within max(0.02, 2%); shaft annotations stacked metres away from tiny outlines (S141 0.09 m2, S145 0.64 m2, S143 1.94 m2) receive their codes this way, each with a note. Codes that no outline claims are reported once in a single deduplicated note.
- Also fixed: the pass-2 nearest-match note had an operator-precedence bug (Math.round(x as number * 1000) computed Math.round(x) * 1000).
- Validation on the real file's extracted data (46 RM$ rings, 443 TEXT/MTEXT labels): 46 rooms, all with S-codes (43 by containment, 3 by area match); areas match the drawing's own area labels (S103 13.77, S113 42.23 vs 42.17, corridor S153 52.81 vs 52.63, stairwell S152 25.45); 8 codes have no outline in the export (S155, S133, S127, S142, S142A, S139, S147, S132: stairs, lifts and shafts) and are reported in notes.
- Files: lib/cad-geometry.ts (new, 110 lines), lib/cad-dxf-fallback.ts (546 -> 585), lib/platform-version.ts V85. No API or UI changes; the Python service is unchanged (it does not know the RM$ layer, so the route falls back to the TS engine both locally and on Render, which is the intended path for this file type).
- Verification: npm run typecheck (apps\web-portal only), node scripts/check-code-health.cjs (fallback 585 and cad-geometry 110, both under the 600 cap), node scripts/build-cloud.cjs; commit "V85 Section 135 autocad room outlines and unit fix"; push, deploy, sidebar shows V85; upload F_02-S_01_GEN_P.dxf in Locations: expect 46 rooms S101..S156 with correct areas, plus notes about the unit override, the three area-matched shaft codes and the eight codes without outlines.
## Section 136 — V86: cad-plans bucket creation via the Storage API

- Bug: the first real plan upload (Floor Plans > Upload DXF) failed with "Could not create the cad-plans bucket. (HTTP 404)". Root cause: /api/cad-plans ensured its Supabase Storage bucket by inserting into the PostgREST path /rest/v1/storage.buckets, which this Supabase project does not expose; the documented Storage API endpoint is /storage/v1/bucket.
- Fix (app/api/cad-plans/route.ts, 123 -> 129 lines): ensureBucket now GETs /storage/v1/bucket/cad-plans first and returns when the bucket exists; otherwise it POSTs /storage/v1/bucket with { id, name, public: true, file_size_limit: 25 MB }. A response saying the bucket already exists is treated as success. HTTP 401/403 reports a clear hint (set SUPABASE_SERVICE_ROLE_KEY in the hosting environment); any other failure keeps the surfaced error with the status and detail.
- The upload path (/storage/v1/object/cad-plans/...), the response shape (storagePath, publicUrl, sizeBytes, format, fileName) and the UI (CadPlanManager) are unchanged, so no other file needed to change.
- Files: app/api/cad-plans/route.ts, lib/platform-version.ts V86 (339 -> 347).
- Verification: npm run typecheck (apps\web-portal only), node scripts/check-code-health.cjs, node scripts/build-cloud.cjs; commit "V86 Section 136 cad plans bucket storage api fix"; push, deploy, sidebar shows V86; Floor Plans > building > floor > Upload DXF with F_02-S_01_GEN_P.dxf should now store the drawing and show it under the rooms, aligned automatically (same file as the room import, same coordinates).
## Section 137 — V87: one-click CAD room cleanup per floor

- Trigger: he uploaded the basement DXF into the Ground Floor by mistake (Revit-style codes -101..-140 landed on the wrong floor) and asked for a fresh start that removes the CAD-imported rooms while BIM rooms stay.
- lib/locations.ts (230 -> 249): isCadImportedRoom (PolygonSource "CAD" or "CAD Sample", the only two values the CAD upload writes; BIM and manual rooms never carry them) and cadRoomRemovalPlan(data, siteId, floor), which returns that floor's CAD rooms split into removable (passes the existing locationDeleteBlockers with no references) and blocked (equipment, desks, work requests or PM schedules still point at them).
- components/modules/locations/LocationDetails.tsx (240 -> 252): when the selected floor has CAD-imported rooms, an amber card under the CAD upload section shows the count and a "Remove CAD rooms" button (locations.write only); new onRemoveCadRooms prop.
- components/modules/locations/LocationsWorkbench.tsx (300 -> 320): removeCadRooms confirms with the floor name, the removable count and any blocked rooms kept, then removes exactly the planned rooms in one setData (site-scoped key set SiteId:bl_id:LevelName:RoomCode) and clears the room selection (panel + app-wide context).
- Scope safety: the action applies to the selected floor only, so the intended CAD rooms on other floors (e.g. the Basement) are untouched; a room that existed before the CAD upload and only got its polygon updated by the import also counts as CAD-imported and is removed with the rest.
- Verification: npm run typecheck (apps\web-portal only), node scripts/check-code-health.cjs (locations.ts 249, LocationDetails 252, LocationsWorkbench 320, all under caps), node scripts/build-cloud.cjs; commit "V87 Section 137 remove cad rooms per floor"; push, deploy, sidebar shows V87; Locations > 02-ESOC > Ground Floor: the amber card shows the CAD room count, Remove CAD rooms clears them and the floor is fresh for the correct drawing; the Basement floor stays intact.
## Section 138 — V88: floor plan visibility in Floor Plans and Locations

- Trigger: he could not switch building or floor on the Floor Plans page (it only follows the Locations selection, and the top bar dropdown is the site, not the building), and asked to also see the room or the complete floor inside Locations.
- Floor Plans page (components/modules/FloorPlanViewer.tsx, 472 -> 507): the header gains Building and Floor dropdowns (site buildings; the selected building's floors sorted by FloorNumber). Switching writes the app-wide location context via useApp setSelectedBuilding/setSelectedFloor, jumps to the new building's first floor, and clears an equipment-locator or BIM deep link so the page stops following the old target.
- Locations preview (NEW components/modules/locations/FloorPlanPreview.tsx, 93 lines): compact static SVG of one floor: room polygons with their codes, the newest active CadPlan underneath (reuses CadPlanLayer with the saved transform, so the drawing lines up exactly as in Floor Plans), a hint line when no room outlines exist yet, optional highlight for one room, optional click-to-jump.
- Wiring (components/modules/locations/LocationDetails.tsx, 252 -> 255): the floor details panel shows the complete floor under the stats tiles (clicking a room jumps to it), the room details panel shows the same floor with that room highlighted.
- During the edit a duplicated header h1 line was caught by the seam check and removed; final file 507 CRLF.
- Verification: npm run typecheck (apps\web-portal only), node scripts/check-code-health.cjs (FloorPlanViewer 507 under the 550 modules cap, FloorPlanPreview 93 under 600, LocationDetails 255), node scripts/build-cloud.cjs; commit "V88 Section 138 floor plan visibility"; push, deploy, sidebar shows V88; Floor Plans: switch 02-ESOC <-> 02-Z with the dropdowns; Locations: select 02-Z > Basement (full floor with the drawing) and a single room (highlighted).
## Section 139 — V89: Floor Plans empty screen gets a building selector

- Trigger: after V88 he still saw no dropdown on Floor Plans. Cause: the V88 header dropdowns render only once a floor is selected; with a cleared location context ("No Building") the page shows only "Please select a floor", with no way to pick anything. The empty screen stranded the user.
- Fix (components/modules/FloorPlanViewer.tsx, 507 -> 513): the empty screen now carries a Building dropdown (same siteBuildings list); picking a building calls the existing switchBuilding, which selects its first floor, after which the V88 header dropdowns take over. Edit hiccup: a duplicated paragraph and a lost </select> during the splice were both caught by seam checks and fixed; final file 513 CRLF.
- Verification: npm run typecheck (apps\web-portal only), node scripts/check-code-health.cjs (513 under the 550 cap), node scripts/build-cloud.cjs; commit "V89 Section 139 floor plans empty screen building selector"; push, deploy, sidebar shows V89; Floor Plans with no floor selected: the Building dropdown is visible on the empty screen and switching works.
- OPEN ISSUE (not this version): his browser state exceeded the 32 MB state API limit (HTTP 413) and the 5 MB localStorage quota ("Browser storage is full"), so all location work since ~30-11 (02-Z Test Building + Basement rooms + both CAD plan metadata + the Ground Floor CAD cleanup) is unsaved, live only in his open tab. Server state is a healthy 2.5 MB at revision 86. Diagnosis pending: sizes per collection from his browser; rescue path via Import/Export > Export JSON (I can trim and re-push it through the open /api/cafm-state API).
## Section 140 — V90: one upload stores the rooms AND the plan; plan panel fixes

- Trigger: after his first clean DXF room import (30 rooms on 02-S_V1/Basement) he uploaded the same file again through the Plan panel; the underlay appeared for a second and then vanished, and he asked why the same plan has to be uploaded twice at all.
- Root cause of the flicker: CadPlanLayer effect depended on the raw plan object; the sync engine replaces the whole world (new object identities) on every poll and save, so the effect re-ran constantly, nulling the drawing between renders, and any fetch hiccup left it hidden until the next plan change.
- Single upload (components/modules/CadUpload.tsx, 118 -> 178): when a real file is uploaded, the room/desk extraction now ALSO posts the same file to /api/cad-plans and stores it as the floor active plan (previous active plan superseded, cadPlanAuditLog uploaded entry, all in the SAME setData as the rooms: one atomic save). The status message states both effects. If the plan storage fails (route down, 401/403), the room import still lands and the message names the plan failure; the sample generator (no file) is unchanged.
- Layer stability (components/modules/plans/CadPlanLayer.tsx, 93 -> 100): the effect now depends only on the plan identity scalars (id/publicUrl/format), keeps the previous render while the parse cache answers, and hides the drawing only when the rendered plan id differs from the active plan id or the fetch failed.
- Remove plan button (components/modules/plans/CadPlanManager.tsx, 306 -> 332): Remove plan next to Replace plan deletes the active plan record from cadPlans and appends a cadPlanAuditLog removed entry (one atomic save). The stored file stays in the bucket (unreferenced, harmless); rooms are never touched. The server zod schema only allows status active|superseded, so deleting the record is the honest representation; this replaces the manual state-API cleanup used on 02-12.
- Verification: npm run typecheck (apps\web-portal only), node scripts/check-code-health.cjs (CadUpload 178, CadPlanLayer 100, CadPlanManager 332, all under caps), node scripts/build-cloud.cjs; commit "V90 Section 140 single upload and plan panel fixes"; push, deploy, sidebar shows V90; Floor Plans > 02-S_V1 > Basement: one Upload DXF with the basement file imports the rooms AND shows the Plan button with the file name and the drawing under the rooms with no flicker during idle polling; Plan panel > Remove plan removes the drawing, keeps the rooms, and leaves an honest audit trail.


## Section 141 (V91) Wrong plan cleanup and collision-safe CAD import

Trigger: the "02-Z - Floor Plan - Basement" DXF belongs to the 02-Z Test
Building (the 02-S_V1 basement is covered by the BIM model), but it had been
attached to 02-S_V1/Basement, so the drawing and the room outlines on that
floor were from the wrong building.

State cleanup (server revisions 97 -> 100, backup
cafm-state-backups/02-ESOC-before-v91-cleanup.json, preflight + force-reset
pattern from rescue-state.cjs): the active plan was removed from
02-S_V1/Basement (audit log action "removed", the bucket file stays), and
Polygon / PolygonSource / NetAreaM2 were stripped from the 30 basement rooms
that the wrong import had written. The 31 basement rooms themselves stay:
equipment references their codes. BIM coverage of that floor is unchanged.

Collision-safe CAD import (CadUpload.tsx): room codes must be unique across
the whole site (the database primary key is site + room code), so a code
already used by a room in another building, or on another floor of the same
building, would silently block the whole save behind the masked 409
"State changed during save". Such codes are now prefixed with the building
id tail ("02-Z" -> "Z-101") before the merge, desks follow the same rename
map, and every rename is listed in the import message. Re-importing the
same floor keeps updating rooms by code as before.

Decisions for the next versions (brainstorm 02-12): merging rooms asks the
admin for the resulting code and name (either merged room's code or a brand
new one, e.g. C012; never assumed) and remaps equipment and ALL work requests
(completed and open) into it; V92 plans the dual geometry source (bimPolygon + cadPolygon,
drawing prefers CAD when the floor has an active plan, BIM otherwise);
V93 plans the admin room-integrity view ("no plan geometry" / "No BIM" /
"No CAD" / equipment with dangling room references) with the room
decommission wizard (equipment: delete / move / unassigned; BIM-sourced
equipment is never deleted because Sync Missing would re-add it; open WRs:
leave / move / cancel with reason; completed WRs stay on history; desks
included; merge two rooms as an alternative to deletion; everything shown
before confirmation; every action logged). Sync lesson from the V91 cleanup:
the browser keeps pending local edits and merges them over the server state,
so a stale tab can resurrect a server-side cleanup on its next push; V92 also
needs a safe "Reload from server (discard local drafts)" action, unlike Reset
Demo Data which overwrites the server with seed data.

Verification: sidebar V91 after deploy; 02-S_V1 Basement shows no plan
underlay and the rooms remain in the list; uploading the 02-Z DXF to
02-Z Test Building > Basement imports rooms with prefixed codes
(Z-101 ...) and the save succeeds instead of failing with the masked 409.

Post-deploy follow-up (Section 141, same day): both user tests passed (02-Z
Test Building > Basement import of the basement DXF = 30 rooms with prefixed
codes, drawing under them, clean save, no masked 409; 02-S_V1 basement shows
no underlay with its 31 rooms intact). The first prefixed import produced
"Z--101" style codes (double dash) because the drawing codes already start
with a dash; resolveCode now drops the leading dashes before prefixing
("Z-101"), and the 30 already imported 02-Z rooms were renamed server-side
to the clean form (revisions 101 -> 103, backup
cafm-state-backups/02-ESOC-before-v91-dash-fix.json; nothing referenced the
old codes: 0 equipment, 0 desks, 0 work requests in 02-Z). A stale browser
tab with pending local edits showed the removed 02-S_V1 plan after the
cleanup and could have pushed it back on its next sync; clearing the
cafm-demo* localStorage keys reloads the clean server state.


## Section 142 (V92) Room labels fit their rooms

Trigger: user request 02-12 - a room label must fit into the size of the
room it names; if it cannot fit, it should only be visible on hover. Until
now the label font was fixed at 2.5% of the viewport on the Floor Plans
page (3 0n the Locations preview), so long labels overlapped small rooms.

What shipped: shared fitRoomLabelFontSize helper in lib/cad-geometry.ts
(approximate 0.62 em glyph advance, 15% margin inside the room bounding
box, one or two label lines). A label that fits at the computed size is
always drawn at that size; a label that would fall below 45% of the base
font (unreadably small) is hidden with opacity-0 and shown by Tailwind
group-hover while the room is hovered, drawn at the base size. Every room
polygon also carries a native <title> tooltip "code - name", so the code
and the full room name are always available on hover even when the label
is hidden. Applied in FloorPlanViewer (code label + open Fast Job badge)
and FloorPlanPreview (Locations details panels).

Roadmap note: the planned dual geometry source (bimPolygon + cadPolygon,
"Reload from server" action) moves to the next version and the admin Room
Registry integrity view to the one after it.

Verification: sidebar V92 after deploy; on Floor Plans > 02-Z Test
Building > Basement large rooms show their code inside the outline, small
rooms show no label until hovered, and hovering any room shows the
tooltip with code and name; same in the Locations floor plan preview.


## Section 143 (V93) Safe reload replaces the dangerous reset

Trigger: real incidents 02-12. (1) A stale browser tab with pending local
edits showed a server cleanup as undone and could have pushed it back; the
only built-in escape was clearing localStorage from DevTools. (2) A browser
copy ballooned past the 32 MB state-save limit (HTTP 413) while the server
state stayed healthy at 2.9 MB, so the tab could no longer sync at all.
(3) User request: hide the Reset Demo Data button and require a password to
run a reset.

What shipped: the Reset Demo Data button is gone from the header; the reset
function stays in the store but first demands a password (RESET_PASSWORD in
cafm-store.tsx) and still asks its confirmation before overwriting the
SERVER state with seed data. In its place a "Reload from server" button
discards this browser site cache and pending drafts after a confirm, then
reloads the page, which re-hydrates straight from the saved server state.
This is the supported escape hatch for stale, stuck or bloated tabs.

Known follow-up for the next version: find what ballooned the browser copy
past 32 MB (the targetKey writer bug from the 97 MB incident is still the
prime suspect and still unfixed); dual geometry source and the admin Room
Registry view follow after that.

Verification: sidebar V93 after deploy; the header shows "Reload from
server" and no Reset Demo Data button; clicking it on a healthy tab reloads
the same clean state; the password-gated reset cannot be reached from the
UI any more.

## Section 144 - V94: Lightweight sync (revision fast path + per-site reads)

Problem (live, 02-12): the free Supabase Nano instance (CPU pegged at 91-97%,
"organization exceeded its quota" banner) could not finish the single
cross-site cafm_blocks read (~12 MB for 5 sites) inside the hosting statement
timeout, so every GET /api/cafm-state failed with HTTP 500 "Could not read
the persisted CAFM state" after 45-60 s. The mobile app then re-downloaded
the full state every 5 s per open tab, which kept the instance saturated and
blocked every sync (a technician's completed checklist stayed stuck in the
device queue for days). Root cause is architectural: every poll paid the full
multi-megabyte read even when nothing changed.

V94 changes (no schema change, no SQL, no data migration):

1. GET fast path (app/api/cafm-state/route.ts): before any state block is
   read, the route queries only cafm_site_revision (a handful of tiny rows);
   when the client offers its current revision in the X-CAFM-Revision header
   the server answers with the existing Stage C envelope
   { revision, state: null, unchanged: true } (X-CAFM-Unchanged: 1) without
   touching cafm_blocks at all. An idle tab now costs the database one
   sub-second query per poll instead of a 12 MB payload fetch.
2. loadSupabaseDatabase: the single /cafm_blocks cross-site query is replaced
   by one small per-site request per known site (Promise.all), so no single
   read can outrun the hosting statement timeout on small compute instances.
   Assembly, migration and validation are unchanged.
3. Mobile app (apps/mobile-app/src/lib/portal-sync.ts): responseSchema accepts
   the unchanged envelope; synchronizePortalOnce offers the site's last seen
   revision (module-level knownRevisions map, updated after every full GET and
   every save POST) via X-CAFM-Revision, but only while both queues are empty;
   an unchanged answer returns immediately as
   { synced: 0, failed: 0, pending: <queue sizes> } and never falls into the
   seed-site branch (state: null is only treated as "site not initialized"
   when the portal does not mark the response unchanged). Saving after a
   change still fetches the full state, as before.
4. Mobile poll interval (App.tsx): background sync runs every 15 s instead of
   every 5 s. The web portal already sent X-CAFM-Revision
   (lib/cafm-state-request.ts) and benefits from the fast path unchanged.

Measured effect: idle polls drop from ~2.9 MB responses (after a 12 MB
database read) to a 45-byte envelope; a full GET reads each site's blocks in
a request sized for one site. The heavy full-state POST (client upload plus
cross-site checks) is deliberately left for the delta-sync version.

Commit: "V94 Section 144 lightweight sync fast path".

## Section 145 - V95: Mobile queue drain and visible sync errors

Problem (live, 02-12-2026): a mobile tab had 4 queued offline mutations that never reached the server (server revision for 02-ESOC stuck at 104, verified via the fast-path GET `{"revision":104,"state":null,"unchanged":true}`). One of them carried the real field completion of WR 2026000051. Code diagnosis (apps/mobile-app/src/lib/portal-sync.ts) confirmed BOTH failure modes the handover brief listed: (Story A) silent skip paths - items with a missing/invalid QueueId only console.error'd, and wrong-site AUDIT_FINDING/EQUIPMENT_INSPECTION/WR mutations/photos fell through without being selected or marked, so they stayed PENDING forever, kept the "N queued" badge up (App.tsx counts PENDING only), kept the X-CAFM-Revision fast path disabled (header is only sent when both PENDING queues are empty), and suppressed the POST entirely (it only fires when applied mutations changed the state), so the revision never moved; (Story B) request() had no timeout of its own, so on the saturated Supabase Nano a hung GET/POST spun "Sync Now" forever with no error.

V95 changes (mobile only; no schema change, no SQL, no server change):

1. portal-sync.ts request(): AbortSignal.timeout(60s GET / 120s POST) combined with the caller signal via AbortSignal.any; a timeout throws a readable "Synchronization timed out after Ns" error that lands on the Sync Now screen as a red error.
2. No silent skips: wrong-site queued mutations/photos are now markFailed() with "Queued change belongs to site X but this device syncs Y; it has been kept and flagged" - kept, never deleted, no longer counted as pending. Items with an invalid QueueId are still console.error'd but are now counted in the returned failed total so they are visible in the sync result.
3. Because only PENDING items are passed to synchronizePortal, marking stuck items FAILED automatically restores the fast path from the next 15 s poll: the tab goes back to ~46-byte unchanged envelopes instead of a 2.9 MB GET.
4. ProfileSettings.tsx "Sync & Offline Mode" card now lists every non-SYNCED queue item (mutation type or PHOTO + WR_ID, PENDING/FAILED, and the ErrorMessage), refreshed every 5 s and after each sync.
5. Delta-POST (sending only the changed WRs via the existing {revision, delta} Stage B path) was deliberately NOT built: per the handover it needs a separate discussion once diagnosis shows whether the queued items are valid for the selected site.

Version bumps: mobile V36 -> V37 (src/version.ts + public/sw.js CACHE cafm-mobile-v37), web-portal PLATFORM_VERSION V94 -> V95. Deploy via `node scripts\deploy.cjs "V95 Section 145 mobile queue drain and visible sync errors"` (typecheck, health, build, commit, push).

Acceptance (verified live where possible): fast-path GET returned revision 104 unchanged:true (46 bytes, ~25 s on the saturated Nano) before the fix; after deploy + one sync cycle the badge drops to 0 (or items show FAILED with reasons), revision bumps above 104, WR 2026000051 shows the queued completion on the web app, and an empty/undrainable queue uses the fast path again. CR/LF equality check passes on every edited file; deploy script runs clean.
## Section 146 - V96: Queue classification before server contact + sync backoff

Context (02-12-2026, live): after V95 deployed (mobile V37 confirmed live via /mobile/sw.js), the 4 queued items still showed PENDING because the Supabase Nano was returning 500 / "statement timeout" on the full ~2.9 MB cafm_blocks reads (Supabase logs + PostgREST 500s on /cafm_blocks?select=site_id,kind,payload), while the lightweight X-CAFM-Revision read still answered {"revision":104,"state":null,"unchanged":true} in 46 bytes (~7 s). The mobile console showed /api/cafm-state 500s and the new V95 "timed out after 60s (GET)" error. Queue export (C:\Projects\cafm-queue-export-2026-12-02.json) proved all 4 PENDING items are valid same-site WR_UPDATEs for 02-ESOC (WR 2026000029, 2026000030, 2026000031, and 2026000051 created 2026-12-02T10:42:58Z carrying the real field completion; photoQueue empty), so they are drainable and must NOT be marked FAILED - they need one successful full read + POST. The gap in V95: classification happened only AFTER the server GET, so during an outage nothing could be flagged and the tab kept doing full reads every 15 s, feeding the meltdown.

V96 changes (mobile only; no schema change, no SQL, no server change):

1. New module apps/mobile-app/src/lib/sync-queue-classify.ts: classifyQueuedItems() holds the V95 selection logic (wrong-site / malformed -> FAILED with reason, kept never deleted; valid same-site -> selected) and runs on LOCAL data only (local workRequests map), no server needed.
2. portal-sync.ts synchronizePortalOnce(): classification now runs FIRST; FAILED marks are persisted to IndexedDB in their own transaction BEFORE the first server request, so a backend outage can no longer hold the queue hostage - the badge drops and the reasons are visible in Settings immediately.
3. The X-CAFM-Revision fast-path header is now sent when nothing DRAINABLE remains (selected + selectedPhotos empty), not only when the stores are empty - so once everything stuck is FAILED, the tab falls back to ~46-byte polls even during an outage.
4. App.tsx: background polling backs off from 15 s to 60 s after a consecutive failed sync (syncFailures ref), so a tab with undrainable items stops hammering a struggling backend with full-state reads; it returns to 15 s after the first success.
5. Delta-POST (Stage B {revision, delta}) still deliberately NOT built; the 4 queued items are valid, so they will drain through the normal full-read + POST as soon as the backend answers one full read.

Version bumps: mobile V37 -> V38 (src/version.ts + public/sw.js CACHE cafm-mobile-v38), web-portal PLATFORM_VERSION V95 -> V96. Deploy via `node scripts\deploy.cjs "V96 Section 146 queue classification before server contact and sync backoff"`.

Acceptance: with an outage, wrong-site/malformed items turn FAILED (red, with reason) without any server contact and the tab uses the fast path; once the backend recovers, the 4 valid 02-ESOC items POST, revision for 02-ESOC bumps above 104 (fast-path GET), and WR 2026000051 shows the queued completion on the web app. CR/LF equality passes on every edited file; check-code-health, typecheck and build-cloud run clean.
## Section 147 - V97: Normalize the last JSON blob kinds into typed tables (real DB cutover)

Decision (02-12-2026, Gregor): full migration, all record kinds - no more per-site-per-kind JSON blobs in cafm_blocks_store. The 35 record kinds moved in V49-V62 stay as they are; this section moves the remaining 15 blob kinds. The 4 scalar counters (pmModelVersion, pmsOrderHighWatermark, blueprintHighWatermark, featureMatrixVersion) deliberately stay as store rows - they are atomic kv values, not records.

Moved kinds -> tables (pattern identical to V49-V62: site_id + seq + identity + data jsonb as load-side source of truth + extracted typed columns + indexes + RLS on/no policies + service_role grants; PK (site_id, seq) for array kinds, (site_id) for singletons):

- record arrays: blueprintAuditLog -> blueprint_audit_log, coordinationRequirements -> coordination_requirements, cadPlans -> cad_plans, cadPlanAuditLog -> cad_plan_audit_log, equipmentAssociations -> equipment_associations
- scalar lists: sites -> site_list, pmMigrationNotes -> pm_migration_notes, mobileMutationIds -> mobile_mutation_ids
- singleton objects (table-driven view parts, exact presence semantics preserved): auditAssurance -> audit_assurance, auditSettings -> audit_settings, siteSlaConfig -> site_sla_config, changeLogSettings -> change_log_settings, ljStageMatrix -> lj_stage_matrix, featurePermissionOverrides -> feature_permission_overrides, bimElementLinks -> bim_element_links

SQL: scripts/supabase-v97-normalize-store-kinds.sql (idempotent, ONE transaction, rollback notes at top and bottom, verification queries 9a-9g after commit). cafm_blocks view grows from 36 to 51 parts; cafm_save_state keeps its exact signature/contract and diff-saves all 50 kinds; cafm_migrate_v44 repointed for fresh installs; cafm_v97_backup snapshots the moved store rows permanently (RLS-blocked). API payloads byte-identical - NO application code changes (web PLATFORM_VERSION bump only; mobile stays V38).

Offline rehearsal (mandatory before paste, 2026-12-02): embedded local PostgreSQL 18.7 (Windows binaries), Supabase-style roles (service_role BYPASSRLS etc.), full V44-V62 chain replayed, drift seeded (02-ESOC rev 104: 19 store rows + building/WR rows; 01-ESTEC rev 12: 3 store rows). File applied TWICE cleanly; per-kind round-trip vs cafm_v97_backup byte-identical; store afterwards = only the 4 scalar counters; backup = 17 rows; cafm_save_state live tests: unchanged payload 104->105 with zero table rewrites (diff-save), changed cadPlans 105->106 rewriting only cad_plans, singleton key absent deleting the row and removing the kind from the view, stale revision raising SQLSTATE 40001; view = 51 parts; save fn = 50 diff guards; cafm_migrate_v44 no-op; cafm_integrity_report 42 checks / 0 errors. 17/17 PASS (runner /tmp/v97-rehearsal/run.cjs, results rehearsal-results.json). Known accepted delta (same semantics V51 introduced): sites that never had an array kind now see "kind": [] instead of the key being absent; singleton kinds keep exact presence.

Honest scope note (recorded per V60 lesson): this completes typed storage for every record kind, but the GET /api/cafm-state full payload is still the whole site state (~2.9 MB for 02-ESOC) because the API contract returns it - that is what melts the free Nano under load. Relief already shipped: V94 fast path (46-byte polls when idle), V95/V96 queue drain + backoff so stuck tabs stop full-reading. Next levers, in order: bigger DB tier (billing), then per-record/delta reads (Stage B delta POST exists server-side; client not built - separate discussion).

Sequence for the paste: 1) deploy this V97 commit (git push + Render) FIRST, 2) paste scripts/supabase-v97-normalize-store-kinds.sql in the Supabase SQL editor, 3) run the 9a-9g verification queries and record ACTUALS in this section + the file header, 4) hard-refresh clients (revision bump not needed - view contract unchanged, but confirm one fast-path GET and one full GET per site). Rollback: bottom of the SQL file (re-merge cafm_v97_backup, drop 15 tables, re-paste v62 file).
## Section 148 - V98: (reserved) sync parse fix - Vibe Code session 07-12

Section number reserved. Content: the sync parse fix, to be completed and documented here by the dedicated Vibe Code session (handover: C:\Projects\cafm-code-session-handover.md, repro state: C:\Projects\cafm-sync-repro-state.json). Do not reuse this number for anything else.

## Section 149 - V99: targetKey writer fix (equipment registry migration no longer corrupts PM target keys)

Incident root cause (02-12: one targetKey grew to 97 MB / a 562,235-character digit run): apps/web-portal/lib/equipment-migration.ts withEquipmentRegistryMigration runs in the demo-seed scope chain on EVERY load/save, and its rewrite() replaced equipment codes inside PM targetKey values by blind substring substitution (next.split(from).join(to) per map entry). A legacy equipment code that is itself a short digit run also matches INSIDE freshly generated 10-digit codes, so each pass rewrites its own output and the value compounds pass over pass. Dormant while every equipment code is 10-digit (verified across all 536 codes), but re-armed by any legacy-coded equipment import.

Fix (web only): the rewrite() targetKey branch now splits the value on the pipe character and replaces only exact EQ: BL: FL: RM: map matches per segment (structured replacement), with an exact whole-value fallback for unprefixed keys; no substring surgery remains anywhere in the migration. lib/wr-target-repair.ts still heals legacy-shape keys on save, so no healing behavior was lost. File: apps/web-portal/lib/equipment-migration.ts (70 lines, CRLF verified). Web PLATFORM_VERSION rides with V100; mobile unchanged (V38).

## Section 150 - V100: Room Registry integrity view and decommission wizard (web only)

New page /admin/room-registry (app/admin/room-registry/page.tsx, 7 lines) rendering components/modules/locations/RoomRegistry.tsx (398 lines, CRLF verified); nav item Room Registry (DoorClosed icon) added to the Administration section of MainLayout (291 lines). Tabs with live counts: All rooms (search; geometry, CAD and BIM coverage chips; equipment, desk, open WR, closed WR, PM and freeze counts per room), No plan geometry (rooms without Polygon), No BIM model (bundled-model HEAD probe /bim/<bl>.ifc.gz per building, cached in state; runtime-uploaded models are NOT detected, stated in the UI), No CAD plan (no active cadPlans row for the site/building/floor), Dangling equipment (equipment whose bl_id/LevelName/RoomCode resolves to no existing room; per-item fix: move to an existing room with an Activity log entry, delete when not BIM-sourced, or leave).

Decommission wizard (gated on locations.write), three steps plus a done screen, applying in ONE setData so the Stage B delta sync pushes only the changed collections: source room removed from rooms; equipment move (with Activity log), leave (stays flagged dangling) or delete, while BIM-sourced items (bimGlobalId or BIM_GlobalId present) are NEVER deleted; desks move or delete; OPEN work requests only: move (bl_id/LevelName/RoomCode plus lowercase levelName/roomCode, ProblemLocation, UpdatedAt, Activity log) or cancel with a required reason (Percentage 27, WorkRequestStatus and WorkRequestSubstatus Cancelled, IsFrozen false, reason logged); terminal states 27, 29 and 100 are never touched and completed WRs are never changed; room PM schedules deactivate (IsActive false) or retarget (bl_id/LevelName/RoomCode plus levelName/roomCode, targetType room, targetKey RM:bl|floor|room) when a target room exists; location freezes are never changed automatically, only counted and warned in the wizard. Merge mode selects a target room and defaults everything to move/retarget; the review step lists every change before the single confirm. Web PLATFORM_VERSION V100; mobile unchanged (V38).

Housekeeping recorded with this section: an accidental byte-identical duplicate of Section 147 (17 lines) was removed from the tail of this file on 03-12; MASTER_SPEC is fully CRLF (CR count equals line count) and every future append must keep it that way.
## Section 151 - V101: Per-room BIM membership check in the Room Registry (web only)

The Coverage chip in the Room Registry only says whether the BUILDING has a bundled model file, which is honest about detection but not about membership (the model and CAFM disagree on individual rooms). V101 adds the honest per-room check: a "Check rooms against model" button in the Room Registry header (visible once a bundled model is detected for any building of the active site) fetches each bundled .ifc.gz, unpacks it with the browser-native DecompressionStream and collects the quoted strings of every IFCSPACE line (Name / Description / LongName / ObjectType; ASCII, max 64 chars) - no web-ifc WASM is loaded for this. A room then counts as "in model" when its RoomCode appears in that building's list, and its chip switches from the per-building "BIM" to "in model" (green) or "not in model" (red). The decommission wizard inventory states membership for the room, the header prints which buildings were scanned, and re-clicking re-scans. Rooms of buildings without a bundled model keep the old chips; "No BIM model" tab semantics are unchanged (per-building detection, bundled files only). Files: apps/web-portal/components/modules/locations/RoomRegistry.tsx (450 lines). Web PLATFORM_VERSION rides with V102; mobile unchanged (V38).

## Section 152 - V102: Educational mode, phase 1 - view hints, ask a question, suggest an idea (web only)

Goal: users get quick hints about what they are seeing and how it works, and can ask questions or suggest ideas from the view itself, with the view link and an optional screenshot stored for the site administrator. What shipped:

- Mode toggle: a "Learn" button (GraduationCap) in the top bar; persisted in localStorage (cafm-edu-mode) with a window event so all mounted components react.
- Hints: lib/education.ts holds a per-route registry (VIEW_LABELS + EDU_HINTS with plain-language "what you are seeing" content for every nav view incl. Room Registry and Educational Feedback); MainLayout renders the dismissable amber EduHintBanner above each view's content when the mode is on (dismissal per route in localStorage).
- Ask / Suggest: the floating EduAskFab (bottom right, mode on) opens a panel pre-filled with the current route and view label; the user writes a question or an idea, optionally attaches a screenshot, and submits. Screenshots are compressed client-side (canvas, max 800px, JPEG 0.6, hard-capped 120 KB, retry at 0.35); records are capped at the latest 20 per list and screenshots older than 14 days are stripped on append, so the state cannot balloon (97 MB lesson). The panel also lists the asker's five most recent questions with any admin answer.
- Admin page: /admin/edu-feedback (nav "Educational Feedback", Administration section; gated to isSiteAdmin / isSuperAdmin) lists questions and ideas newest-first with asker, view link, text, screenshot thumbnail (opens full-size in a new tab), a "Mark answered" flow with an answer text for questions, a status select for ideas (new / accepted / implemented / declined) and a remove action.
- Storage: two new state kinds, eduQuestions and eduIdeas (types in lib/cafm-data.ts, records in lib/education.ts). Verified end-to-end with no SQL work: the client scopeData spreads unknown keys through, buildSyncDelta sends any changed collection generically, the server delta schema accepts any collection, cafm_save_state persists any non-excluded kind through the generic cafm_blocks_store path (the splatShowcases precedent, diff-guarded), and the cafm_blocks view returns store rows through its store-passthrough part. The only server change: stateSchema in route.ts declares both kinds as loose records (z.array(z.record(z.string(), z.unknown())).optional()) because it is .strict(); route.ts is now exactly at its 665-line cap. The mobile stateSchema is .passthrough() and needs nothing.

Files: lib/education.ts (219), components/common/Education.tsx (250), app/admin/edu-feedback/page.tsx (15), MainLayout wiring (295), lib/cafm-data.ts (+4), app/api/cafm-state/route.ts (+1 declaration line, 663 lines; the first deploy attempt tripped the code-health growth limit at 666/665 because the two kinds plus comment sat on three lines - compacted to one). Web PLATFORM_VERSION V102; mobile unchanged (V38).

## Section 153: ESA-preparation WP-1, deny-by-default APIs, demo and external-service hardening (V103)

Motivation: the ESA POC readiness report (03-12-2026) listed an open production API, the client-side-only actor model, and demo-era reset capabilities as critical pre-ESA findings. This work package closes the configuration-level findings; the server-authoritative actor architecture follows in WP-2.

- New lib/server-auth.ts (server-only): authorizeSyncRequest enforces a Bearer token on every CAFM API route; production without CAFM_SYNC_TOKEN (or CAFM_API_TOKEN) denies all calls unless CAFM_ALLOW_OPEN_SYNC=1 (explicit transition switch for rescue workflows, never to be set in ESA profiles); NODE_ENV != production (next dev, disk backend) stays open; token comparison stays timing-safe; a configured token shorter than 32 chars refuses everything rather than nothing. allowDemoReset gates the force-reset POST path (CAFM_ALLOW_DEMO_RESET=1, off by default).
- Token enforcement now covers /api/cafm-state (GET + POST), /api/cad-plans (POST), /api/cad-parse (POST), /api/bim-models (GET/POST/PATCH); /api/equipment-details inherits it by delegating to the cafm-state GET. The old per-route authorize() was removed from route.ts (which also frees line budget there: 663 -> 658).
- New lib/api-auth.ts (browser): apiAuthHeaders() attaches Authorization from NEXT_PUBLIC_CAFM_SYNC_TOKEN (baked at build time; the env var must be set on the host BEFORE the production build). Wired into: cafm-state-request, CadUpload (cad-parse + cad-plans), CadPlanManager, UploadIfcModal, useBimMutations (PATCH + raw download), LocateInBim, ifc-cafm-bridge. The mobile app already sent the token from VITE_CAFM_SYNC_TOKEN; scripts/backup-state.cjs and scripts/rescue-state.cjs now attach it from the environment as well.
- CORS (cafm-state route + equipment-details route): the *.onrender.com / *.vercel.app suffix wildcards are removed; allowed origins are now own host, localhost dev origins, plus an explicit comma-separated CAFM_ALLOWED_ORIGINS list.
- Demo reset: the hard-coded reset password is gone (cafm-store.tsx). reset() now requires the build flag NEXT_PUBLIC_CAFM_ENABLE_DEMO_RESET=1 (lib/feature-flags.ts; unset in every production profile) plus a typed "RESET" confirm, and the server refuses force-reset POSTs unless CAFM_ALLOW_DEMO_RESET=1. Rescue/surgery procedure: set both flags temporarily in the hosting env, run rescue-state.cjs with CAFM_SYNC_TOKEN set, remove the flags again.
- Firebase removal: the firebase client dependency is dropped from apps/web-portal/package.json, lib/firebase/config.ts and the root firebase.json, firestore.rules, firestore.indexes.json, storage.rules are deleted. functions-core remains in the workspace as dormant reference code pending an explicit removal decision.
- External services: the Splat Showcase (superspl.at iframes) is feature-gated by NEXT_PUBLIC_CAFM_ENABLE_SPLAT (default ON so the current demo is unchanged; every ESA/local profile sets 0) - the tab, the station "Open the Splat library" button and the SplatLibrary render are all conditional. The five example.com QR placeholder URLs in lib/utils/sampleData.ts become internal cafm-qr:<code> payloads and the shared-schema QRCodeUrl field is relaxed from z.string().url() to z.string() (old saved values still validate).
- Known remaining dev/debug surfaces, deliberately NOT removed yet (WP-9 profiles + ESA decisions): demo auto-seed on the first save of an empty site, the server-side "Generate sample DXF" generator, education screenshot capture, the mobile cafm_api_base_url override.

Deployment order (CRITICAL, keeps the live demo healthy): 1) node scripts\backup-state.cjs 2) generate a 32+ char token 3) set CAFM_SYNC_TOKEN, NEXT_PUBLIC_CAFM_SYNC_TOKEN and VITE_CAFM_SYNC_TOKEN in the Render environment FIRST 4) pnpm install (lockfile refresh after the firebase removal), rebuild packages\shared-schema (QRCodeUrl schema change), then node scripts\deploy.cjs "V103 Section 153 deny by default APIs demo and external service hardening" 5) verify sidebar V103, state load, save, DXF plan upload, mobile sync, and that an untokened curl GET now returns 401.

Files: NEW lib/server-auth.ts (36), NEW lib/api-auth.ts (10), NEW lib/feature-flags.ts (8), NEW scripts/backup-state.cjs (65, read-only full-state backup of all five sites with SHA-256 manifest), app/api/cafm-state/route.ts (658), app/api/equipment-details/route.ts, app/api/cad-plans/route.ts, app/api/cad-parse/route.ts, app/api/bim-models/route.ts, lib/cafm-store.tsx, lib/cafm-state-request.ts, lib/ifc-cafm-bridge.ts, components/modules/CadUpload.tsx, components/modules/plans/CadPlanManager.tsx, components/modules/bim/UploadIfcModal.tsx, components/modules/bim/useBimMutations.ts, components/common/LocateInBim.tsx, components/modules/ground-stations/GroundStationsWorkspace.tsx, lib/utils/sampleData.ts, packages/shared-schema/src/equipment.ts, apps/web-portal/package.json, scripts/rescue-state.cjs, platform-version.ts V103 (481), MASTER_SPEC Section 153. Web PLATFORM_VERSION V103; mobile unchanged (V38). The Monday sync-parse fix moves to V104.

## Section 154: ESA-preparation WP-2 phase 1, server-authoritative actor context, auth adapter interface (V104)

Motivation: WP-1 (Section 153) closed the open API, but the actor model stayed client-side-only at heart: the server resolved the X-CAFM-Actor-Id header inline in route.ts, accepted writes from actors it could not verify against the site registry, and stamped modified_by from the self-asserted X-CAFM-Person header. This phase makes actor resolution server-authoritative and pluggable, without inventing any ESA SSO claims: the OIDC adapter for ESA implements the same AuthAdapter interface later, so no business module changes when real SSO lands.

- New lib/server/actor.ts (server-only): ActorContext { actorId, personName, siteId, source } produced by an AuthAdapter interface (authenticate(request, site): ActorContext | null). DevTokenAuthAdapter (now) validates the V103 Bearer token and extracts the identity headers. resolveRequestActor replaces the inline actor block in the cafm-state POST with the identical local + cross-site SuperAdmin resolution logic from lib/governance-actor.ts (route.ts 658 -> 657, inside the 665 cap; validateGovernance still runs before and after the merge with the resolved globalActor - strict actor rejection is an additional gate, not a replacement).
- Rollout chosen explicitly (decision of 03-12-2026, option B): OBSERVE MODE now - a write whose actor cannot be verified against the site's users/userAccessProfiles registry is logged ("Unverified actor write attempt" with site, actorId and a bootstrap flag) but accepted, so behaviour is unchanged today. STRICT MODE - set CAFM_STRICT_ACTOR=1 and unverified write actors get 403 "Unknown actor: the site registry does not verify this person"; flip it only after the observe logs stay clean during normal use. Every ESA profile sets it (WP-9). The first save of a site with no stored state is the bootstrap exception (allowed and logged, strict or not, because no registry exists yet to verify against).
- Audit stamping: recordBlueprintRevisions now receives the SERVER-VERIFIED actor name (registry person name, falling back to the claimed person, then "Web Portal") instead of the raw self-asserted header.
- Reads stay token-gated only (the V103 boundary): scripts\backup-state.cjs and the internal equipment-details delegation send token-only GETs without identity headers, so read-side enforcement would break them. observeReadActor logs "Unverified actor read" when a claimed person cannot be verified in the loaded site state; full GET-side enforcement ships with the ESA adapter decision (WP-9 profiles / WP-10 ESA questions).
- Compatibility: the web portal sends X-CAFM-Actor-Id + X-CAFM-Person; the mobile app sends X-CAFM-Person only (resolveRequestActor falls back to the person name - no mobile change, mobile stays V38); rescue-state.cjs sends "Rescue Script", which will NOT verify, so state surgeries require CAFM_STRICT_ACTOR to be unset while they run (same temporary-flag procedure as CAFM_ALLOW_DEMO_RESET). CAFM_STRICT_ACTOR is server-side runtime-only: no rebuild, no build-time env var, OFF by default, so this deploy changes nothing for users until the flag is set.

Deployment order: 1) node scripts\backup-state.cjs 2) node scripts\deploy.cjs "V104 Section 154 server-authoritative actor auth adapter observe mode" 3) verify sidebar V104, state load and save, mobile sync 4) watch the Render logs for "Unverified actor write attempt" and "Unverified actor read" during normal use (these are the flip-decision signals) 5) once the logs stay clean, set CAFM_STRICT_ACTOR=1 in the Render environment (no rebuild needed) and re-test one save 6) future state surgeries: temporarily unset CAFM_STRICT_ACTOR together with setting CAFM_ALLOW_DEMO_RESET, run rescue-state.cjs, restore both.

Files: NEW lib/server/actor.ts (96), app/api/cafm-state/route.ts (657: the 7-line inline actor block becomes a 4-line adapter call, +2 read-observe lines), platform-version.ts V104 (492), MASTER_SPEC Section 154. Web PLATFORM_VERSION V104; mobile unchanged (V38). The Monday sync-parse fix moves to V105 (update C:\Projects\cafm-code-session-handover.md accordingly).

## Section 155: ESA-preparation WP-3 phase 1, database transport extraction, the DatabaseAdapter seam (V105)

Motivation: the readiness report lists Supabase lock-in as a top migration blocker. The state persistence mechanics lived inline in the cafm-state route (backend resolution, PostgREST transport, atomic file replacement, error mapping), so every future storage change meant route surgery on a file that was already at its 665-line cap. This phase moves them behind a seam so the future PgAdapter (direct node-postgres against a local Docker Postgres 16, WP-4/WP-5) is a new file plus one interface, not a route rewrite.

- New lib/server/database.ts (127 lines, server-only): resolveBackend() (Supabase env or .data disk or temporary fallback, verbatim logic incl. the HTTPS check and the read-only fallback order), supabaseRequest() (PostgREST transport with the exact same error strings: 409 -> null, 404 -> the V44 migration hint, SQLSTATE 40001 body -> null, 413 -> the Stage B split hint, otherwise "Supabase CAFM state request failed (status)"), loadSupabaseRaw() (the V94 one-small-request-per-site block assembly, returning the unvalidated { sites } document), replaceDatabase() (the Windows EPERM/EBUSY rename retry), persistenceError() (the zod/ENOENT/ENOSPC/EACCES/EBUSY message mapping).
- DatabaseAdapter interface declared as the WP-3 seam: loadRaw() returns the unvalidated multi-site document (the route keeps validating with its own zod databaseSchema, so no validation moves and no behavior changes), saveSite() returns the stored revision or null on a revision conflict. The current Supabase/disk code is not yet wrapped as adapter classes: phase 2 (WP-3) wires saveSite through the interface and adds the object-storage seam; behavior today is byte-identical.
- route.ts: the five moved functions are deleted, the imports shrink (fs constants/mkdir/access/rename/os no longer needed there), load() stays in the route as the one schema-coupled 13-line assembly, backend() call sites become resolveBackend(). route.ts shrinks 657 -> 558 lines, far under the 665 cap, restoring headroom for future work.
- Deliberately unchanged: the cafm_save_state RPC call flow in POST, the GET revision fast path, the disk write path with its lock and __CAFM_CLOUD_STATE__ fallback, all error texts users may depend on.

Deployment order: no env vars, no schema change, no dependency change: 1) node scripts\backup-state.cjs (green backup, five OK) 2) npm run typecheck in apps\web-portal + node scripts\check-code-health.cjs (route.ts 558; new file database.ts 127 under the 600 cap) 3) node scripts\deploy.cjs "V105 Section 155 database transport extraction adapter seam" 4) verify sidebar V105, state load and save, mobile sync 5) untokened curl GET still 401 (V103 regression check).

Files: NEW lib/server/database.ts (127), app/api/cafm-state/route.ts (558), platform-version.ts V105 (503), MASTER_SPEC Section 155. Web PLATFORM_VERSION V105; mobile unchanged (V38). The Monday sync-parse fix moves to V106 (update C:\Projects\cafm-code-session-handover.md).

## Section 156: ESA-preparation WP-3 phase 2a, object-storage seam (V106)

Motivation: the readiness report lists the public-read Supabase "cad-plans" bucket (anyone with the project URL can read every uploaded drawing) and the ephemeral Render-local BIM file store as migration blockers. This phase establishes the object-storage seam so the backend becomes a one-file switch; phase 2b then makes storage private-by-default end to end.

- New lib/server/object-storage.ts (108 lines, server-only): ObjectStorage interface (ensure, put, get, delete, publicUrl). SupabaseStorageAdapter: the V86 bucket bootstrap (Storage API /storage/v1/bucket, check-first, tolerate duplicates, the service-key hint) and the /storage/v1/object upload with identical error texts, plus get/delete/publicUrl helpers. LocalFileStorageAdapter: private-by-default bytes under .data/files (a Docker volume in WP-4), path-traversal-safe, no public URL - publicUrl() throws with the phase 2b pointer; reads stream through the authorized /api/files route once 2b lands.
- app/api/cad-plans/route.ts (131 -> 105 lines): the inline ensureBucket and the upload fetch are replaced by adapter calls; every check, response shape, error text and status code is unchanged (including the SUPABASE_URL-missing 500 and the transitional publicUrl in the response for existing client compatibility). The route refuses local storage for now with the same 500 message, because without /api/files a locally stored plan cannot be rendered by the browser yet - 2b lifts this.
- Phase 2b scope (next): the authorized /api/files/... streaming route, client rewiring (CadUpload, CadPlanManager, UploadIfcModal, useBimMutations, LocateInBim, ifc-cafm-bridge) to internal storage paths, publicUrl retirement with backward compatibility for already-saved records, and the BIM route's .data/bim storage wired through the same seam (fixes the ephemeral-BIM finding together with WP-4 volumes).

Deployment order: no env vars, no schema change, no dependency change: 1) node scripts\backup-state.cjs (five OK) 2) npm --prefix apps\web-portal run typecheck, node scripts\check-code-health.cjs 3) node scripts\deploy.cjs "V106 Section 156 object storage seam" 4) verify sidebar V106, then the first real DXF upload (Floor Plans -> Upload DXF): the plan must upload and render as before 5) mobile unchanged (V38).

Files: NEW lib/server/object-storage.ts (108), app/api/cad-plans/route.ts (105), platform-version.ts V106 (515), MASTER_SPEC Section 156. Web PLATFORM_VERSION V106; mobile unchanged (V38). The Monday sync-parse fix moves to V107 (update C:\Projects\cafm-code-session-handover.md).
## Section 157: ESA-preparation WP-3 phase 2b, authorized file streaming, publicUrl retirement (V108)

Motivation: closes the public-bucket finding from the readiness report end to end. In 2a the drawing bytes moved behind the ObjectStorage seam; in 2b the only reader stops being the public bucket URL and becomes the token-gated /api/files route, so uploaded drawings are no longer readable by anyone who guesses the project URL. BIM storage (.data/bim) is already private and token-gated; its remaining gap is durability on the ephemeral Render disk, which the WP-4 Docker volume fixes, so its seam wiring (the ObjectStorage interface needs list/metadata operations for the BIM route's directory model) is deliberately not bundled here.

- New app/api/files/[...path]/route.ts (56 lines): token-gated GET (same authorizeSyncRequest as the state/CAD routes, 401 text names CAFM_SYNC_TOKEN), traversal-safe path segments, streams bytes via ObjectStorage.get for BOTH backends (Supabase bucket during the transition, private local files by design), Content-Type by extension, immutable-object caching (private, max-age=3600; storage paths end in a UUID), 404 when the object is gone. The ObjectStorage.get signature tightened to Uint8Array<ArrayBuffer> (type-only, adapters already returned it).
- New lib/plan-file.ts (36 lines, browser): planFileUrl() fetches the bytes with the Authorization header (apiAuthHeaders) and hands out cached object URLs - <img>/SVG/anchors cannot send headers; plans are immutable so object URLs are cached per plan id for the session. Legacy fallback: records saved before this change still carry a readable publicUrl and it is used when the authorized read fails. openPlanFile() opens a plan (PDF) in a new tab.
- Client rewiring: CadPlanLayer (118 lines) renders DXF and PNG/JPG through planFileUrl (V90 identity-field effect semantics kept; images appear one fetch later instead of loading from the public URL synchronously); CadPlanManager (338) validates uploads by storagePath+format, renders fresh uploads, auto-fits and opens PDFs through the helper; CadUpload (218) drops the publicUrl requirement from the upload result and no longer stores it on new plan records.
- Server: app/api/cad-plans/route.ts (107) stops returning publicUrl (storagePath is the reference); app/api/cafm-state/route.ts state schema makes cadPlans.publicUrl optional (old records keep theirs; new records omit it); lib/cafm-data.ts CadPlan.publicUrl becomes optional with the legacy-fallback note.
- Deliberately out of scope here: the BIM seam wiring above; flipping the cad-plans bucket to private in the Supabase dashboard can happen any time after this deploy (old records' publicUrl fallback would then 403 for pre-2b clients only; 2b clients read via /api/files). The Monday sync-parse fix remains V107.

Deployment order: no env vars, no dependency change: 1) node scripts\\backup-state.cjs (five OK) 2) npm --prefix apps\\web-portal run typecheck, node scripts\\check-code-health.cjs 3) node scripts\\deploy.cjs "V108 Section 157 authorized file streaming" 4) hard refresh (Ctrl+F5), verify sidebar V108 5) Floor Plans: the existing plan must still render (DXF overlay), Align/Auto-fit works, a PDF plan opens in a new tab via the Open button, and a fresh plan upload (e.g. PNG) renders 6) mobile unchanged (V38; it never used publicUrl).

Files: NEW app/api/files/[...path]/route.ts (56), lib/plan-file.ts (36), app/api/cad-plans/route.ts (107), app/api/cafm-state/route.ts (558), lib/cafm-data.ts (152), components/modules/CadUpload.tsx (218), components/modules/plans/CadPlanManager.tsx (338), components/modules/plans/CadPlanLayer.tsx (118), lib/server/object-storage.ts (108, type-only), platform-version.ts V108 (533), MASTER_SPEC Section 157. Web PLATFORM_VERSION V108; mobile unchanged (V38).
## Section 158: ESA-preparation WP-4, production containers, LOCAL-POC profile (V109)

Motivation: the readiness report's migration blockers include the platform's dependency on managed Supabase (Postgres + Storage) and on Render's ephemeral disk. WP-4 turns the LOCAL-POC profile draft into runnable code: a four-container stack (nginx, app, PostgREST, PostgreSQL 16) that starts on a clean machine with Docker alone, keeps plan/BIM files on a durable volume, and leaves the live Render deployment untouched. It also closes readiness-report integration gap 1 (option b): with both storage backends working end to end, this profile needs no Supabase Storage API at all.

- New Dockerfile (48 lines, multi-stage, node:20-bookworm-slim, corepack pnpm@9.15.9 per packageManager): the build stage installs the workspace with --frozen-lockfile, bakes the browser tokens (NEXT_PUBLIC_CAFM_SYNC_TOKEN / VITE_CAFM_SYNC_TOKEN build args into ENV before the build) and runs the same pnpm run build:cloud gate as Render (code-health, shared-schema, mobile PWA into public/mobile, wasm copy, next build); the runtime stage copies /app, pre-creates and chowns apps/web-portal/.data (the appdata volume target), runs as USER node and starts with the render.yaml command (pnpm exec next start --hostname 0.0.0.0 --port 3000).
- New .dockerignore (19): node_modules, .git, .data, .next*, dist, public/mobile, public/wasm, .env* - secrets stay out of the image; the mobile PWA and the wasm assets are built inside the image, not copied from a dev machine (public/mobile is gitignored, so the Docker build MUST run build:cloud).
- New docker-compose.yml (90): db (postgres:16-alpine, user/db "cafm", POSTGRES_PASSWORD from .env, pgdata volume, pg_isready healthcheck) with a two-script init: postgres-poc-roles.sql as 00-roles.sql (PostgREST's authenticator anon role - plain PG lacks it) and supabase-v44-blocks.sql as 01 (the only plain-PG-compatible init: cafm_blocks, cafm_site_revision, cafm_save_state / cafm_migrate_v44 RPCs; the legacy table-era v49-v97 scripts are NOT mounted - the app writes the V44 blob layout directly). postgrest (v12.2, PGRST_DB_SCHEMAS public, anon role authenticator, port 3000). app (build args filled from CAFM_SYNC_TOKEN; SUPABASE_URL=http://postgrest:3000 - the bare PostgREST base, the app appends /rest/v1; SUPABASE_SERVICE_ROLE_KEY=CAFM_SERVICE_KEY because PostgREST ignores key headers and the app requires the variable; CAFM_OBJECT_STORAGE=local; appdata volume mounted at .data; node fetch healthcheck; depends on db healthy). nginx (1.27-alpine, port 80 ONLY so a clean machine starts without certificates).
- New nginx/cafm.conf (60): HTTP proxy to app:3000 with client_max_body_size 200m (BIM), 300s proxy read/send timeouts, gzip, security headers, and a commented TLS block showing the ESA production shape (certificates at the edge; the proxy body is identical).
- New env.example (17): CAFM_SYNC_TOKEN (>= 32 chars, generated FRESH for this stack - never reuse the live Render token), CAFM_SERVICE_KEY (any value; PostgREST ignores key headers, the app requires the variable), POSTGRES_PASSWORD. New scripts/postgres-poc-roles.sql (7): create role authenticator nologin.
- New docs/DOCKER-START.md (66): the clean-machine start (install Docker -> clone -> cp env.example .env -> fill in 3 values -> docker compose up -d --build, ~10-15 min first build), the four verification steps (portal + sidebar version, /mobile, untokened curl 401, tokened GET; a fresh database is EMPTY - WP-5 owns the migration rehearsal), day-2 commands (logs, down, down -v, update), backups (pg_dump + the appdata volume, outside the repo), the TLS pointer and scope notes.
- App changes (V109): lib/server/object-storage.ts (115) resolveObjectStorage() honors CAFM_OBJECT_STORAGE=local ahead of the SUPABASE_URL auto-detection - the mixed profile has SUPABASE_URL pointing at a bare PostgREST for the DATA path, and without the pin the resolver would pick the Supabase Storage adapter and upload plan files to a PostgREST that has no /storage/v1; on Render the variable stays unset and behavior is unchanged. app/api/cad-plans/route.ts (108) drops the Supabase-only env pre-check and the local-backend refusal: uploads work on both backends, streamed back through the authorized /api/files route (V108); every other check, response and error text is unchanged.
- Deliberately out of scope: the direct node-postgres PgAdapter behind the database seam and the data migration rehearsal + reconciliation are WP-5; flipping the live Supabase cad-plans bucket to private stays an optional post-V108 action; BIM seam wiring is unchanged (its durability gap is fixed by the appdata volume).

Deployment order: the app changes deploy like every version (Render profile unchanged, no env var required there): 1) node scripts\backup-state.cjs (five OK) 2) npm --prefix apps\web-portal run typecheck, node scripts\check-code-health.cjs 3) node scripts\deploy.cjs "V109 Section 158 containers" 4) verify sidebar V109, mobile sync, untokened curl GET still 401. The container stack itself is a SEPARATE local test afterwards: follow docs/DOCKER-START.md on a machine with Docker (docker compose up -d --build, then the four verification steps). Update C:\Projects\cafm-code-session-handover.md: WP-4 = V109 (Section 158), the Monday sync-parse fix stays V107.

Files: NEW Dockerfile (48), .dockerignore (19), docker-compose.yml (90), nginx/cafm.conf (60), env.example (17), scripts/postgres-poc-roles.sql (7), docs/DOCKER-START.md (66), lib/server/object-storage.ts (115), app/api/cad-plans/route.ts (108), platform-version.ts V109 (555), MASTER_SPEC Section 158. Web PLATFORM_VERSION V109; mobile unchanged (V38).
## Section 159: ESA-preparation WP-5, migration rehearsal + reconciliation, PostgREST ownership fix (V110)

Motivation: WP-5 proves the live data moves into the WP-4 LOCAL-POC stack losslessly, with a per-collection reconciliation report as evidence - closing the "unknown migration pitfalls" risk from the plan. Planning the rehearsal scripts surfaced a latent WP-4 bug first: the POC compose ran PostgREST with PGRST_DB_ANON_ROLE=authenticator, a role that exists but holds no table grants in plain PostgreSQL (and the V44 tables' RLS has no policies). Every app request would run as that role: the cafm_save_state rpc (SECURITY DEFINER) keeps working while the app's cafm_site_revision / cafm_blocks reads fail - the local stack would save but never read back, masked by the "fresh database is empty" expectation until the first real write.

- docker-compose.yml fix (110 lines): PostgREST runs every unauthenticated request as the OWNER "cafm" (PGRST_DB_ANON_ROLE=cafm), which bypasses the V44 RLS (enabled, no policies) - the same posture as the live app's service-role key on Supabase. The auth boundary stays the app's CAFM_SYNC_TOKEN gate (V103). Corrections found the same day, on the first real docker compose up: (1) the image tag is postgrest/postgrest:v12.2.2 - the "v12.2" from the readiness-report draft never existed on Docker Hub; (2) first attempt removed PGRST_DB_ANON_ROLE entirely, but PostgREST v12 then disables anonymous access completely (every request fails with PGRST302 "Anonymous access is disabled" - the app cannot read its own state), so the anon role points at the owner instead; the original draft's authenticator role has no table grants in plain PG and would have broken reads the same way; (3) standalone PostgREST serves its tables at the ROOT path, so the Supabase /rest/v1 dialect the app (and the rehearsal scripts) speak had no route - every request 404'd. nginx/cafm.conf (83 lines) gained an internal listener on port 3100 bridging /rest/v1/<path> -> postgrest/<path> (the Supabase gateway shape); the app's SUPABASE_URL is now http://nginx:3100 inside the compose network, and nginx publishes 127.0.0.1:3100 loopback-only on the host for the WP-5 scripts; PostgREST itself has no host port at all. scripts/postgres-poc-roles.sql (11) comment updated (the authenticator role stays for Supabase parity, created but unused in the POC); docs/DOCKER-START.md scope note updated to match; docs/REHEARSAL.md prereq updated to the gateway shape.
- docker-compose.yml addition: postgrest now also publishes a LOOPBACK-ONLY host port, 127.0.0.1:3100, for the rehearsal scripts. Never exposed beyond the machine.
- New scripts/migrate-rehearsal.cjs (119 lines): for each of the five sites, reads the live envelope (GET /api/cafm-state with the live CAFM_SYNC_TOKEN - the same read-only path as backup-state.cjs) and imports it into the local PostgREST through the same cafm_save_state rpc the app uses, PRESERVING the source revision (p_expected_revision=0 on a fresh site, p_new_revision=source revision): a raw data move with no app-route merge, audit re-stamping or renumbering. Skips already-present sites; --force re-imports against the destination's current revision. Post-import verification per site: the revision row equals the source revision and the cafm_blocks row count equals the source top-level collection count. Refuses to run unless CAFM_REHEARSAL_DEST is loopback; the source is GET-only, so the live deployment can never be written.
- New scripts/reconcile-report.cjs (111 lines): reads every site from BOTH the live API and the local app API (http://localhost/api/cafm-state with the POC token - so the migrated state must also pass the local app's full state schema; a GET failure is itself a finding) and reports per site: revision parity, per-collection counts for every top-level state key (all 56 collections - sites, buildings, floors, rooms, desks, equipment, workRequests, deletedWorkRequests, users, QA, change log, CAD plans, BIM links, ... - enumerated generically as the union of both sides' keys), and a canonical (key-sorted, read-order-independent) whole-state comparison. Exit 1 on any revision or count mismatch or fetch failure; a whole-state difference with equal counts is informational (something wrote after the import, or live moved between the two runs).
- New docs/REHEARSAL.md (62 lines): the runbook - prerequisites (local stack up per DOCKER-START.md, both tokens), the fresh-database check (select from cafm_site_revision), migrate, reconcile, a failure-interpretation list (including the IsInstallation-class schema-drift case the rehearsal exists to catch), what the rehearsal proves and deliberately does not prove (CAD/BIM plan FILES live in object storage, not the database - the cadPlans collection is metadata only; the file move is part of WP-10's package), and saving the report output as WP-5 evidence for the ESA package.
- No app code changes in this version beyond the platform constant; the live Render deployment is never written by the rehearsal.

Deployment order: the rehearsal itself needs NO Render deploy (app code untouched - deploy V110 with the standard pipeline whenever convenient to keep the sidebar in sync; no env var changes). Local run after the WP-4 stack is up: 1) git pull + docker compose up -d --build (applies the compose fix and the new port) 2) $env:CAFM_SYNC_TOKEN="<live token>"; node scripts\migrate-rehearsal.cjs (5x OK, source revisions preserved) 3) $env:CAFM_POC_TOKEN="<POC token>"; node scripts\reconcile-report.cjs (every site OK, counts and revisions identical) 4) save the reconcile output into C:\Projects\cafm-prep-backups\wp5-rehearsal\ as the WP-5 evidence. Update C:\Projects\cafm-code-session-handover.md: WP-5 = V110 (Section 159), the Monday sync-parse fix stays V107.

Files: NEW scripts/migrate-rehearsal.cjs (119), scripts/reconcile-report.cjs (111), docs/REHEARSAL.md (62), docker-compose.yml (110), scripts/postgres-poc-roles.sql (11), docs/DOCKER-START.md (66), platform-version.ts V110 (574), MASTER_SPEC Section 159. Web PLATFORM_VERSION V110; mobile unchanged (V38).
## Section 160: ESA-preparation WP-5 fix, plain-HTTP backend opt-out for the Docker POC network (V111)

Motivation: the first end-to-end rehearsal run surfaced the last integration gap of the LOCAL-POC profile. With the tokens, the PostgREST gateway and the imports all working, the local app's GET still failed with "Could not read the persisted CAFM state." - the underlying error was the V105 resolveBackend() guard: SUPABASE_URL must be https-or-localhost, and the POC app's SUPABASE_URL (http://nginx:3100, the internal /rest/v1 gateway from Section 159) is neither. A Docker service name can never satisfy a guard written for the Render profile, so the seam needs an explicit, separate opt-out rather than a silent rule bend.

- lib/server/database.ts (133 lines): resolveBackend() accepts CAFM_ALLOW_HTTP_BACKEND=1 as an explicit plain-HTTP backend opt-out; with the flag unset (Render, any production profile) the https-or-localhost guard is byte-for-byte unchanged. The flag means "I trust this backend URL to stay inside this machine" - exactly the compose-internal network; it is never set on Render.
- docker-compose.yml (115 lines): the app service sets CAFM_ALLOW_HTTP_BACKEND=1 with the same rationale in a comment. No other env changes; the browser tokens, the rehearsal scripts and the already-imported data are untouched.
- nginx/cafm.conf (95 lines): the internal /rest/v1 gateway strips the app's Supabase-style key headers (proxy_set_header Authorization/apikey "") before forwarding to PostgREST. Found at the end of the same rehearsal run: the app sends apikey + Authorization: Bearer <service key> on every request (correct for real Supabase, where the key is a JWT), but this PostgREST has no JWT secret and a non-JWT bearer made it fail with 500 instead of treating the request as anonymous. In this profile those headers are meaningless; auth remains the app's CAFM_SYNC_TOKEN gate. With this, the rehearsal ran fully green: all five sites imported with source revisions preserved (01-ESTEC 5, 02-ESOC 120, 03-HQ 4, 04-ESRIN 4, 05-ESAC 4; 47-51 blocks, 1.8-3.2 MB per site), reconcile reports every collection count equal and the whole state identical on both sides - the evidence is saved in C:\Projects\cafm-prep-backups\wp5-rehearsal\.
- Operational gotchas found during the same run (documented in docs/REHEARSAL.md, 64 lines): docker compose gives the SHELL's environment variables precedence over .env - a $env:CAFM_SYNC_TOKEN set in the PowerShell session for migrate silently rebuilt the app with the LIVE Render token instead of the .env POC token (destination 401 with matching lengths); clear the shell variable before any compose command and set it again for the scripts afterwards.

Deployment order: 1) node scripts\backup-state.cjs (five OK) 2) npm --prefix apps\web-portal run typecheck, node scripts\check-code-health.cjs 3) node scripts\deploy.cjs "V111 Section 160 poc http backend" 4) verify sidebar V111 and mobile sync on Render (behavior identical; the flag is unset there). Then the LOCAL finish of the WP-5 rehearsal: docker compose up -d --build (applies V111 + the flag), node scripts\reconcile-report.cjs (all five sites OK), save the output into C:\Projects\cafm-prep-backups\wp5-rehearsal\ as the WP-5 evidence. Update C:\Projects\cafm-code-session-handover.md: WP-5 = V110 + V111 (Sections 159-160), the Monday sync-parse fix stays V107.

Files: lib/server/database.ts (133), nginx/cafm.conf (95), docker-compose.yml (115), docs/REHEARSAL.md (64), platform-version.ts V111 (586), MASTER_SPEC Section 160. Web PLATFORM_VERSION V111; mobile unchanged (V38).
## Section 161: ESA-preparation WP-6, ops readiness: health endpoint, structured logging, correlation IDs, startup env validation, equipment drift observation (V112)

Motivation: the readiness report's "zero operability" finding: until now the deployment could only be judged healthy by poking business endpoints with a token, logs were unstructured console lines with no way to correlate a client-reported incident to one request, misconfiguration surfaced only when a request failed, and the strict/loose validation split between mobile and server let the IsInstallation drift class wedge the mobile queue silently. WP-6 makes the deployment observable and monitorable on both profiles (Render and the Docker POC stack).

- New app/api/health/route.ts (62 lines): GET /api/health is deliberately PUBLIC (no token - monitoring and ESA operators must be able to ask "alive and correctly configured?" without secrets; the body never contains secrets). 200 = ok, 503 = degraded. Body: status, platform version (version identification), uptimeSeconds, timestamp, durationMs, checks - a tiny database probe (one revision row read through the same database seam the app uses, 5 s timeout), the startup env validation errors, and syncToken.configured (boolean only).
- New lib/server/logging.ts (37 lines): leveled structured logger - one JSON line per event (ts, level, msg, requestId, fields), threshold from CAFM_LOG_LEVEL (debug|info|warn|error, default info), errors to stderr. Message texts of the wired sites are unchanged; only the transport changes.
- New middleware.ts (18 lines): stamps X-Request-Id onto every /api/* request (keeps a caller-provided one) and echoes it on the response; matcher is limited to the API routes. lib/server/logging.ts attaches the same id to every log line: one client-reported incident maps to exactly one request and its lines.
- New instrumentation.ts (16 lines) + lib/server/env-check.ts (38 lines): the Next startup hook (experimental.instrumentationHook enabled in next.config.js, 19 lines) runs once per server process, logs the platform version banner and the environment findings through the structured logger. env-check is pure (no I/O, never throws, never blocks startup): CAFM_SYNC_TOKEN presence/length (V103), SUPABASE_URL/key pairing (V105), CAFM_ALLOW_HTTP_BACKEND warning (V111), CAFM_STRICT_ACTOR info (V104).
- New lib/server/equipment-check.ts (31 lines): observe-mode strict EquipmentSchema validation (shared-schema, the same schema the mobile app enforces) on the state about to be persisted in every cafm-state POST. Drift is logged with a per-site count and a 3-record sample, never rejected - the CAFM_STRICT_ACTOR pattern. The mobile-queue-wedging drift class (booleans as strings) can never enter silently again; enforcement is a one-line flip once the drift counts stay zero across all sites.
- app/api/cafm-state/route.ts (569 lines): the six console.* sites move to the structured logger (messages unchanged) and the POST gains the 6-line observe call after the merge/reconcile step, inside the existing line cap. lib/server/actor.ts (99 lines): the two observe-mode actor warnings move to the structured logger with correlation ids.
- scripts/backup-state.cjs (73 lines): CAFM_STATE_API optionally points the green-backup ritual at another deployment of the same API - the local POC stack (http://localhost/api/cafm-state with the .env POC token). Unset = the live Render API, byte-for-byte the previous behavior. Restore for the POC stack is migrate-rehearsal.cjs --force (WP-5), integrity is reconcile-report.cjs (WP-5) - the rehearsal pair doubles as the restore/integrity pair.
- docs/DOCKER-START.md (69 lines): verification step 5 (curl /api/health, expect 200 + status ok + version) and the local-stack backup recipe (CAFM_STATE_API + POC token, clear it afterwards so backups hit the live API again).

Deployment order: 1) node scripts\backup-state.cjs (five OK) 2) npm --prefix apps\web-portal run typecheck, node scripts\check-code-health.cjs 3) node scripts\deploy.cjs "V112 Section 161 ops readiness" 4) after ~5 minutes verify: https://cafm-enterprise-platform.onrender.com/api/health returns 200 with "status":"ok" and "version":"V112", the sidebar shows V112, mobile sync still works (the middleware and instrumentation touch every request path) 5) local: docker compose up -d --build, then http://localhost/api/health (200, V112) and one Phone WR update to confirm the middleware is transparent to the mobile client. Update C:\Projects\cafm-code-session-handover.md: WP-6 = V112 (Section 161); the Monday sync-parse fix stays V107; optional CAFM_STRICT_ACTOR flip unchanged; equipment enforcement flip is a future one-line change once drift logs stay clean.

Files: NEW app/api/health/route.ts (62), lib/server/logging.ts (37), lib/server/env-check.ts (38), lib/server/equipment-check.ts (31), middleware.ts (18), instrumentation.ts (16), app/api/cafm-state/route.ts (569), lib/server/actor.ts (99), next.config.js (19), scripts/backup-state.cjs (73), docs/DOCKER-START.md (69), platform-version.ts V112 (606), MASTER_SPEC Section 161. Web PLATFORM_VERSION V112; mobile unchanged (V38).
Addendum to Section 161 (no new section number): the V112 history entry pushed platform-version.ts to 606 lines, past the 600-line modular file cap, so check-code-health failed at deploy time. Fix: the per-version history comments (V38..V112) moved verbatim into the new docs/VERSION-HISTORY.md (607 lines incl. its header; markdown is outside the guardrail scan roots), and platform-version.ts became the 6-line facade with the unchanged export - a comments-only move, behavior identical, callers untouched. From V113 on, each new version entry is added to docs/VERSION-HISTORY.md, keeping the facade under the cap permanently. Rides with the V112 commit; deployment order unchanged.

## Section 162: save-rpc gateway-504 bounded retry (V113)

Motivation: two live mobile WR updates on 02-ESOC (V112 verification day) each took minutes to persist and surfaced the red sync banner "Could not persist the CAFM state ... (HTTP 500)" before self-healing through the V95/V96 mobile retry design. The V112 structured log identified the cause: Supabase's shared PostgREST gateway answered 504 on the /rpc/cafm_save_state call - a gateway timeout on the biggest site's multi-block save, not an app defect and not a Render restart (health uptime proved the instance continuous).

- lib/server/database.ts (154 lines): supabaseRequest now attaches the gateway status to the thrown error (message unchanged); new supabaseRequestWithRetry retries a call once after 2 s when the status is 502/503/504, and rethrows everything else unchanged.
- app/api/cafm-state/route.ts (572 lines): the cafm_save_state rpc call goes through supabaseRequestWithRetry. Double-apply safety: the rpc is atomic and revision-checked (p_expected_revision), and the mobile dedupes by mutation id, so a retry whose first attempt actually committed returns the revision conflict (null -> 409) and the client's reload path resolves cleanly. Reads and every other error path are untouched.
- Mobile behavior unchanged: the V95/V96 queue + 60 s backoff stays as the outer safety net; the server-side retry just removes the common transient blip from the user-visible path.

Deployment order: 1) node scripts\backup-state.cjs (five OK) 2) npm --prefix apps\web-portal run typecheck, node scripts\check-code-health.cjs 3) node scripts\deploy.cjs "V113 Section 162 save rpc 504 retry" 4) verify: sidebar V113, https://cafm-enterprise-platform.onrender.com/api/health returns 200 "V113", and one Phone WR update syncing within seconds with no banner.

Files: lib/server/database.ts (154), app/api/cafm-state/route.ts (572), platform-version.ts V113 (6), docs/VERSION-HISTORY.md (+13), MASTER_SPEC Section 162. Web PLATFORM_VERSION V113; mobile unchanged (V38).

## Section 163: sync-parse defensive fix (V114, the reserved Monday fix, formerly V107)

Motivation: the fix reserved since the start of the ESA-preparation program (bumped V104 -> V105 -> V106 -> V107 as the work packages took the numbers, then frozen as "the Monday sync-parse fix"). Symptom: the local portal once showed "State sync: Failed to execute 'json' on 'Response': Unexpected end of JSON input" during a Docker POC container restart. Cause: lib/cafm-state-request.ts called response.json() before checking response.ok, so an empty or non-JSON body (the nginx 502 page while the app container restarts, any proxy blip) threw the raw browser exception into the State sync banner instead of a readable error.

- lib/cafm-state-request.ts (44 lines): the body is read as text and parsed defensively. Empty or unparseable body + failing status -> StateRequestError "HTTP <status> - the server did not return data (it may be restarting)." (the store's normal sync-error path: visible, mute-able, cleared by the normal sync loop); empty body + ok -> the existing "Invalid state response."; parseable responses behave identically to before (same messages, same details handling).
- lib/server/database.ts (158 lines): the V113 supabaseRequestWithRetry now logs one warn line per gateway blip ("Supabase gateway blip; retrying state request", status + truncated query) before its 2 s wait, making the backend timeout frequency countable per day; the error still only logs when the retry also fails.
- Numbering: the fix ships as V114 (not the reserved V107) so PLATFORM_VERSION stays monotonic after V108-V113 shipped in the meantime; the handover's "Monday fix = V107" line closes with "shipped as V114 (Section 163)".

Deployment order: 1) node scripts\backup-state.cjs (five OK) 2) npm --prefix apps\web-portal run typecheck, node scripts\check-code-health.cjs 3) node scripts\deploy.cjs "V114 Section 163 sync parse fix" 4) verify: sidebar V114, https://cafm-enterprise-platform.onrender.com/api/health returns 200 "V114", one Phone WR update green. Optional local proof of the fixed banner: docker compose stop app, open the portal (expect the readable restart message instead of the raw json exception), docker compose start app.

Files: lib/cafm-state-request.ts (44), lib/server/database.ts (158), platform-version.ts V114 (6), docs/VERSION-HISTORY.md (+16), MASTER_SPEC Section 163. Web PLATFORM_VERSION V114; mobile unchanged (V38).

## Section 164: mobile shows the technical-completion timestamp (V115, mobile V39)

Motivation: after completing WRs from the phone, the mobile completion banner showed Recorded Time, Checklist and Follow-Up chips but not WHEN the work was technically completed - that timestamp was only visible in the portal's history. Requested live on 2026-12-04.

- apps/mobile-app/src/components/ExecutionHub.tsx (317 lines): (1) the completion banner gains a "Technically completed: <dd.mm.yyyy hh:mm>" chip (formatDateTimeDDMMYYYY from shared-schema) between Recorded Time and Checklist; (2) the completion flow stamps CompletedAt: now on the WR record - the shared-schema analytics lifecycle field that analytics/core.ts and the portal popup already read but no app path ever wrote; (3) the chip's source is wr.CompletedAt ?? the last "78%" activity log entry's createdAt, so WRs completed BEFORE this change (and portal-completed WRs, whose trace texts also mention 78%) display their timestamp immediately.
- apps/mobile-app/src/version.ts: MOBILE_APP_VERSION V38 -> V39.
- Web app code unchanged (PLATFORM_VERSION V115 keeps the sidebar/health verification ritual); the mobile PWA ships through the same deploy because scripts/build-cloud.cjs builds it into the portal's public/mobile. No schema change: CompletedAt is an existing optional field, accepted by the save route since it first appeared (analytics-history-seed wrote it, PMWorkRequestPopup preserves it).

Deployment order: 1) node scripts\backup-state.cjs (five OK) 2) npm --prefix apps\web-portal run typecheck, npm --prefix apps\mobile-app run type-check, npm --prefix apps\mobile-app run test, node scripts\check-code-health.cjs 3) node scripts\deploy.cjs "V115 Section 164 mobile technical completion timestamp" 4) verify: portal sidebar V115, /api/health 200 "V115", then on the Phone (after the PWA picks up the update): open a previously completed WR (e.g. today's 2026000054) -> the banner shows "Technically completed: <today's time>"; complete one new WR -> the same chip with the fresh stamp.

Files: apps/mobile-app/src/components/ExecutionHub.tsx (317), apps/mobile-app/src/version.ts V39, platform-version.ts V115 (6), docs/VERSION-HISTORY.md (+11), MASTER_SPEC Section 164. Web PLATFORM_VERSION V115; mobile V39.
## Section 165: live checklist visibility - mobile WR-delta sync + web live-watch (V116, mobile V40)

Goal: a technician's Yes/No checklist answer on the phone appears in the web portal within 1-2 s. Root cause: every mobile save uploaded and downloaded the full ~3 MB site state, so on a loaded backend the round trip took tens of seconds.

Changes (zero server route changes - the Stage B delta protocol from Section 96 is reused as-is):

1. apps/mobile-app/src/lib/portal-sync.ts: new exports getKnownRevision(site) and pushWorkRequestDelta(site, person, revision, wr, mutationIds, signal) - builds { revision, delta: { workRequests: [wr], deletedWrIds: [], collections: { mobileMutationIds: mutationIds } } } and POSTs it through the existing request() helper; on success records the returned revision in knownRevisions.
2. apps/mobile-app/src/lib/offline-engine.ts: syncAfterChanges(wrId) (the debounced trigger after a checklist answer in App.tsx saveSelected) first tries tryDeltaPush(wrId). The fast path applies only when ALL hold: online and not simulatedOffline, a known revision exists for the site, the PENDING syncQueue contains only WR_UPDATE/WR_ASSIGNMENT mutations for that single WR, and no PENDING photo for it. On success the queue item is marked SYNCED with the same bookkeeping as the full path (SyncedAt + lastSyncTime). On ANY error (409 stale revision, network, validation) or any unmet condition it falls back to the existing full syncNow - the queue stays PENDING until the server confirms, so no data loss and no double-apply (cafm_save_state is still revision-checked, mobileMutationIds still carried). Offline behavior 100% unchanged: offline saves still queue in IndexedDB, reconnect still uses the full path.
3. apps/web-portal/lib/cafm-store.tsx: new refcounted export setLiveWatch(boolean); while at least one watcher is mounted the existing revision fast-path GET poll reschedules at 1000 ms instead of 2500 ms (same cheap {revision, state:null, unchanged:true} envelope - no extra load when nobody watches).
4. Watchers wired on mount/unmount in components/modules/WRChecklistReview.tsx, WRActivityTimeline.tsx, TechnicianStepExecution.tsx (rendered only while that WR is open).

Known limitation (deliberate, no route change): the delta POST response still carries the full next state (route replies `next`), so the upload is small but the response is full-size; the revision bump is what the web poll keys on. A slim delta reply (?slim=1 -> { revision } only) is a one-line route change saved for when the Nano profile requires it.

Tests: 6 new V116 cases in apps/mobile-app/src/lib/portal-sync.test.ts (delta used when conditions hold; full path when photos pending / another WR queued / offline / no known revision; 409 triggers full fallback with queue preserved and knownRevision not advanced; mobileMutationIds carried; knownRevision updated from the delta response) - all pass. The 14 pre-existing failures in these two suites (WP-7 test rot: memory-db shim lacks tx.store.index, UpdatedAt fixture drift, blueprint fixture schema, jsdom gaps) are unchanged by this version. web typecheck clean; mobile type-check shows only the pre-existing TableColumns TS2307.

Version bumps: PLATFORM_VERSION V115 -> V116, mobile V39 -> V40 (version.ts + sw.js cafm-mobile-v40), VERSION-HISTORY entry, this section.
## Section 166: delta fast-path robustness (V117, mobile V41)

Symptom (live, 04-12-2026 ~18:00): after updating the phone to the V116 build, checklist
answers + the 78% completion on WR 2026000049 sat unsynced for 5+ minutes while the web
popup still showed only the two pre-update answers. Diagnosis: knownRevisions is an
in-memory map - after every reload / service-worker update it is empty, so the V116 delta
fast path was ineligible and every answer waited for a full ~3 MB GET+POST on the loaded
Nano (60 s GET timeout, V96 60 s backoff). Two fixes, no protocol change:

1. portal-sync.ts / new lib/sync-delta-push.ts (file-cap split; portal-sync.ts stays the
   facade and re-exports the helpers): every successful sync now also persists
   `revision:<site>` into the syncMetadata store (in the same transaction as lastSyncTime),
   and the new exported loadKnownRevisions(db) restores the map; OfflineEngine calls it
   lazily once per session (ensureKnownRevisions) before both the full sync and the delta
   fast path. The delta path is therefore available from the first answer after an update.
2. pushWorkRequestDelta: SyncRequestError now carries the parsed error body; on a 409 the
   route's reply contains the server's current revision, so the delta is retried once with
   that fresh revision instead of dropping to the full sync. Any other error still falls
   back to the full path (queue untouched until confirmed).
3. Live follow-up (same day): the fast path no longer requires a stored revision at all -
   with none, it POSTs the delta with revision 0, the route's 409 carries the real
   revision, and the V117 retry resolves it. So even the FIRST answer after an app
   update goes out as a small delta, never waiting for a full ~3 MB GET on a loaded
   backend (this was the observed "60s GET timeout / 2+ min not live" symptom: a fresh
   session had no persisted revision key yet because no full sync had ever succeeded).
   On success all same-WR PENDING queue items are marked SYNCED (superseded by the latest
   payload), exactly like coalescePendingWorkRequestUpdates on the full path.

Tests: new case "retries the delta once with the server's fresh revision on 409 (no full
sync)" plus the six V116 cases all pass; the 14 pre-existing suite failures (WP-7) are
unchanged. Versions: PLATFORM_VERSION V116 -> V117, mobile V40 -> V41 (version.ts +
sw.js cafm-mobile-v41), VERSION-HISTORY entry, this section.
## Section 167: delta fast path bootstraps without a stored revision (V118, mobile V42)

Live follow-up to Section 166 (04-12-2026 ~18:30): even with V117 deployed, the phone still
showed "Synchronization timed out after 60s (GET)" and the web popup did not live-refresh,
because a fresh session had no `revision:<site>` key in syncMetadata yet (no full sync had
ever succeeded on it), so the delta fast path stayed ineligible and every answer waited
for a full ~3 MB GET on the loaded Nano. Fix (offline-engine.ts tryDeltaPush): the known
revision is no longer a hard requirement - with none stored, the delta POST goes out with
revision 0, the route's 409 carries the server's current revision, and the Section 166
retry in pushWorkRequestDelta resolves it in one extra round trip. No full GET needed to
bootstrap. On success all same-WR PENDING queue items are marked SYNCED (superseded by
the latest payload), exactly like coalescePendingWorkRequestUpdates on the full path.
Tests: the "no stored revision" case now asserts the delta is used (revision 0 -> 409 ->
retry) with syncNow never called; all 7 V116-V118 delta cases pass, 14 pre-existing WP-7
failures unchanged. Versions: PLATFORM_VERSION V117 -> V118, mobile V41 -> V42.
## Section 168: live-refresh hardening + sync debug logging (V119, mobile V43)

Field report (04-12-2026 ~21:10, after V118): mobile delta push works ("Synchronization
complete. 1 changes sent. 10 remain queued") and the checklist/status do reach the web
popup - but 1-2 minutes late, with the web banner "State sync: Could not read the
persisted CAFM state. (HTTP 500, site 02-ESOC)". Diagnosis: when a mobile push bumps the
revision, EVERY watching web tab fires a full ~3 MB state GET at once; on the loaded Nano
those reads hit the statement timeout (HTTP 500) and the V116 1s live-watch poll retried
them in a herd, feeding the meltdown. Checklist vs status delay was the same full-read
retry queue, not a different path.

Changes (no protocol change, no route change):

1. Web: new lib/sync-log.ts - syncLog() prints one timestamped [cafm-sync HH:MM:SS] line
   per event (info: revision changes, full-state applies with workRequest counts, backoff
   steps, live-watch on/off; debug/verbose: per-poll unchanged, per-request lines) - plus
   PollBackoff: poll delay is 1000 ms in live-watch / 2500 ms normally, doubling on
   consecutive failures up to a 30 s cap, with 0-400 ms jitter so tabs do not herd. On a
   healthy backend a mobile answer is detected and applied within ~1-2 s; under load the
   tab degrades to sparse retries instead of hammering.
2. Mobile: same [cafm-sync] log lines - delta push ok (from/to revision, upload bytes, ms),
   409 retry with the server revision, fast-path skip reasons (offline / other WRs queued /
   non-WR mutation / photos pending), full-sync fallback reason, and per-request
   method/status/bytes/ms at debug level in request().
3. cafm-store.tsx stays within its baseline (backoff lives in sync-log.ts).

How to read the logs when debugging: DevTools console, filter "cafm-sync"; enable Verbose
for per-poll lines. Watch: mobile "delta push ok" -> web "server revision changed" ->
"server state applied" should be within ~1-2 s on a healthy backend; a growing gap plus
HTTP 500 lines means the database tier is the bottleneck (see Section 147 scope note).

Tests: the 7 V116-V118 delta cases still pass; 14 pre-existing WP-7 failures unchanged.
Versions: PLATFORM_VERSION V118 -> V119, mobile V42 -> V43 (version.ts + sw.js v43),
VERSION-HISTORY entry, this section.
## Section 169: equipment move asks about its work requests (V120, mobile V43)

Problem: moving an equipment item to a different room (details panel, location
pickers, Save) rewrote only the equipment record; open work requests referencing it
kept pointing at the old room forever, with no signal to anyone.

Locked behavior:

1. The prompt appears only when BOTH the location actually changed (bl_id, LevelName
   or RoomCode differ from the loaded baseline) AND at least one OPEN work request
   references the equipment (EquipmentCodes includes the code; open = Percentage not
   in [27, 29, 100]). Otherwise the save is exactly as before - no prompt.
2. Exactly three options, no cancel: "Move the open work requests with the equipment"
   (default, recommended), "Leave them in the old room", "Decide per work request".
   Per-WR with 5 or fewer candidates shows the inline checkbox list (all checked by
   default); with more than 5 it shows the count with Move all / Leave all plus a
   "Choose individually" expandable scrollable list.
3. Terminal WRs (27 Cancelled, 29, 100 Closed) are never listed and never touched.
4. Moving a WR sets bl_id/LevelName/RoomCode (plus legacy levelName/roomCode) and
   ProblemLocation = "bl / LevelName / RoomCode", and appends one kind:"log" Activity
   entry per moved WR: "Location updated to <label> because equipment <code> was
   moved" - the same field handling as the RoomRegistry decommission wizard.
5. The equipment record keeps its existing change-description Activity entry for the
   location change (equipmentChangeDescriptions).
6. Everything (equipment + moved WRs) is applied in ONE setData, keeping the existing
   JSON baseline concurrent-edit guard. The prompt sits between clicking Save and the
   write; the modal uses the max-h-[85vh] flex-column card with plain wording.

Code: new apps/web-portal/lib/equipment-move.ts (pure helpers:
findOpenReferencingWorkRequests, applyEquipmentMoveWithWorkRequests, moveWrChoiceIds,
locationLabelOf, isOpenWorkRequest; TERMINAL_WR_PERCENTAGES = [27, 29, 100]) and new
apps/web-portal/components/modules/equipment/EquipmentMoveWrPrompt.tsx (the modal).
EquipmentRegistry.tsx only wires state + render. The RoomRegistry dangling-equipment
fix (applyDangling) now routes through applyEquipmentMoveWithWorkRequests so its open
referencing WRs follow the equipment too; the decommission wizard (applyWizard) already
asks about open WRs with its own options and is unchanged. AddEquipmentModal creates
new records and is exempt; load-time migrations are not setData writes.

Verified (05-12-2026): npm run typecheck inside apps/web-portal clean,
node scripts/check-code-health.cjs passed, CRLF intact in every touched file
(CR count == line count). Manual scenarios for Gregor: (1) move an equipment with 2-3
open referencing WRs and confirm each WR followed with an Activity entry; (2) move one
with only completed WRs - no prompt, no WR change; (3) the leave choice; (4) the
more-than-5 path.

Versions: PLATFORM_VERSION V119 -> V120, mobile unchanged V43, VERSION-HISTORY entry,
this section.
## Section 170: CAD import wizard with metadata + diff review (V121, mobile V43)

Mission B phase 1. The old CadUpload blind upsert (rooms added/updated, disappeared
rooms silently kept, no report, no metadata step) is replaced by a real import
system: ONE diff engine (lib/floor-import/), TWO sources later (CAD now, IFC in
V123/Section 172) - both produce the same floor snapshot (rooms: code, name, area,
polygon; plus desks) which is compared against the CAFM rooms of one
(site, building, floor).

Wizard (components/modules/locations/FloorPlanImportWizard.tsx, launched from the
CadUpload facade in FloorPlanViewer and LocationDetails):

1. File step: upload DXF or generate the sample (same /api/cad-parse contract).
2. Metadata step: building + floor pickers with smart defaults (file name such as
   "02-Z_GroundFloor.dxf", latest active cadPlan, preselected floor from the
   caller); a NEW floor can be created here (LevelName + FloorNumber, following
   the LocationsWorkbench creation pattern).
3. Diff review (lib/floor-import/differ.ts), three panels with counts and
   checkboxes: NEW rooms (default all checked), MISSING rooms (rooms of the floor
   absent from the drawing - always KEPT, flagged with MissingFromPlanAt, per-room
   links to the Room Registry decommission wizard / V87 remove-CAD-rooms card, and
   a display-only "possible rename" hint when a code disappeared while a
   similar-named code appeared; never auto-applied), CHANGED rooms (area beyond
   max(0.5 m2, 1% of existing) or name differs, old vs new shown, default checked).
4. Attributes for NEW rooms only: code/name/area read-only, Unit + Category free
   text (managed list in V122).
5. Review & confirm: plain list of every change, then ONE setData applying rooms
   + desks (replaced for the floor) + floors + plan supersede/active + one
   cadPlanAuditLog entry with summary counts (added/updated/flaggedMissing/desks)
   and renamedCodes.

Engine: lib/floor-import/{types,code-guard,differ,apply,metadata,cad-source}.ts,
each < 150 lines. code-guard.ts is the V91 site-unique-code guard moved verbatim
(foreign site codes get the building-tail prefix, e.g. "02-Z" -> "Z-101", and are
reported). RoomSchema gains optional Unit? and MissingFromPlanAt? (rooms ride the
loose records path in the state route, so no route change for rooms; the
cadPlanAuditLog zod in the route gained optional summary/renamedCodes, backward
compatible). Room Registry gains a "Missing from latest plan" integrity tab and a
per-room chip (DD-MM-YYYY); the flag clears when the room reappears in a later
import.

Acceptance: re-import over existing CAD rooms shows correct new/missing/changed;
missing rooms kept + flagged and shown in the Registry, flag clears on
re-appearance; rename hint display-only; V91 collisions still prefixed and
reported; new floor end-to-end (plan + rooms + desks); desks replaced per floor;
plan supersede/active correct; audit entry has counts; one setData per apply.

Verified (05-12-2026): shared-schema npm run build ok, npm run typecheck inside
apps/web-portal clean, node scripts/check-code-health.cjs passed, CRLF intact in
every touched file. Manual scenarios for Gregor: (1) re-import 02-Z Basement DXF
over existing rooms and check the three panels; (2) simulate a missing room;
(3) simulate a renamed room (hint only); (4) import into a brand-new floor.

Versions: PLATFORM_VERSION V120 -> V121, mobile unchanged V43, VERSION-HISTORY
entry, this section.
## Section 171: managed room attributes (V122, mobile V43)

Mission B phase 2.

1. New persisted kind `roomCategories` (records: id, siteId, label, sortOrder?)
   riding the generic store path exactly like eduQuestions/eduIdeas: type in
   lib/cafm-data.ts (RoomCategoryRecord) + ONE `roomCategories: records.optional()`
   line in the strict stateSchema of app/api/cafm-state/route.ts. No SQL, no
   Supabase changes.
2. Admin UI: /admin/room-categories (sidebar Administration > Room Categories,
   gated isSiteAdmin || isSuperAdmin, same pattern as /admin/edu-feedback).
   Add / rename / remove / reorder (up/down) via plain setData writes; when the
   site has no categories yet, a "Load starter list" button seeds: office,
   workshop, laboratory, kitchen, toilet, corridor, storage, meeting room,
   technical room, sanitary.
3. RoomSchema gains optional `SpaceType` ("Floor" | "Room" | "External") - the
   spatial TYPE, deliberately NOT named Category (Gregor's draft had two fields
   both called Category; the floor/room/external one is Space Type). `Unit?`
   already exists from V121. Shared-schema rebuilt; rooms ride the loose records
   path in the route, so no route change is needed for room fields.
4. LocationEditor room form gains: Unit (free text, datalist suggestions from
   existing room Unit values), Category (dropdown from the managed list with a
   free-text "Other" fallback so old free-string values keep working), Space Type
   (dropdown). LocationsWorkbench persists all three in the room body.
5. The V121 import wizard attributes table now uses the managed list for Category
   when the site has one (select; a not-yet-managed current value stays as an
   extra option), otherwise keeps the free-text input with existing values.

Verified (05-12-2026): shared-schema npm run build ok, npm run typecheck inside
apps/web-portal clean, node scripts/check-code-health.cjs passed, CRLF intact in
every touched file. Manual scenarios for Gregor: category admin CRUD + reorder +
starter seed; LocationEditor room dropdowns (Unit suggestions, Category managed
list + free-text fallback with an old value, Space Type); import wizard
attributes table picks from the managed list.

Versions: PLATFORM_VERSION V121 -> V122, mobile unchanged V43, VERSION-HISTORY
entry, this section.
## Section 172: BIM (IFC) as second source in the same import wizard (V123, mobile V43)

Mission B phase 3. ONE diff engine, TWO sources: the import wizard's first step
now offers "CAD drawing (DXF)" or "BIM model (IFC)"; both produce the same floor
snapshot and flow through the same metadata step, diff review, attributes table
and single-setData apply.

New lib/floor-import/ifc-source.ts - no second IFC parser and no web-ifc WASM in
the wizard: the STEP text is scanned directly (the V101 RoomRegistry IFCSPACE
scan, extended) for IfcSpace code (Name) / human name (Description/LongName),
storey via IfcRelAggregates AND IfcRelContainedInSpatialStructure (both occur in
the wild; the bundled models use RelAggregates), and NetFloorArea via
IfcRelDefinesByProperties -> IfcPropertySet -> IfcPropertySingleValue ->
IfcQuantityArea when the model carries quantities (the bundled models do not).
Model files: runtime uploads via /api/bim-models reusing the bridge's
fetchIfcBuffer (IndexedDB-cached), bundled models via /bim/<bl_id>.ifc.gz with
gunzipBytes; when no model file exists for a building the wizard says so in the
source step ("no model file available") and the load button stays disabled.

Engine adjustments: SnapshotRoom.NetAreaM2/Polygon are optional now (BIM gives
area only when present, never a polygon); the differ compares areas only when
both sides have one (name changes still flag); the apply writes only present
fields. BIM imports keep the floor's desks (replaceDesks=false) and store no CAD
plan; the audit entry gets action "bim-imported" / planId "bim-import". PolygonSource
enum gains "BIM" (RoomSchema extended, shared-schema rebuilt; the Room Registry
chip renders any PolygonSource value, so "BIM" shows without further changes).

Offline rehearsal on the real bundled models: 02-S_V1.ifc.gz -> 275 IfcSpaces
across 8 storeys (Ground Floor: 29 rooms, codes 001..), S01-BL-2.ifc.gz -> 213
spaces across 29 storeys (L1 - Block 35: 22 rooms, names like "Restroom");
produceIfcSnapshot throws a clear error for a floor the model does not have.

Verified (05-12-2026): shared-schema build ok, npm run typecheck inside
apps/web-portal clean, node scripts/check-code-health.cjs passed, CRLF intact in
every touched file. Manual scenario for Gregor: run the wizard against a bundled
model (02-S_V1 or S01-BL-2), pick a storey, review the diff, apply.

Versions: PLATFORM_VERSION V122 -> V123, mobile unchanged V43, VERSION-HISTORY
entry, this section.
## Section 173: dual area values with explicit conflict decision (V124, mobile V43)

Mission B phase 4 - closes the floor-plan/BIM import system.

RoomSchema gains optional `CadAreaM2?`, `BimAreaM2?` and `AreaSource?`
("CAD" | "BIM" | "Manual") beside the existing chosen `NetAreaM2`
(shared-schema rebuilt; rooms ride the loose records path in the state route,
so no route change).

Import behavior (lib/floor-import/apply.ts + new lib/floor-import/areas.ts):

1. Each source stores its own measured value: CadAreaM2 on CAD imports, BimAreaM2
   on IFC imports (only when the model carries a NetFloorArea quantity).
2. The chosen NetAreaM2 follows the V91-era convention BY DEFAULT: CAD wins while
   the floor has an active plan (this import's stored plan or a previous one),
   else BIM, else the incoming value, else the current one.
3. NEVER silently overwrite a user decision: while AreaSource is set (an explicit
   choice in LocationEditor or the Room Registry), imports update only the
   source-specific fields, never NetAreaM2. The conflict UI re-asks ONLY when a
   stored source value changes again in a later import (both stored values differ
   beyond max(0.5 m2, 1% of the larger) -> conflict shown again).

Conflict UI ("which is correct": Use CAD value / Use BIM value / enter manually):
LocationEditor shows a conflict box under Net area (sets NetAreaM2 + AreaSource,
persisted through LocationsWorkbench) plus the current area-source label; the
Room Registry row shows an "area <value> m² · <source|auto>" chip and the same
inline CAD/BIM/manual choice. The decision sets AreaSource via applyAreaDecision.

Offline rehearsal of areas.ts: 10 vs 12 -> conflict; 100 vs 100.4 -> agree;
100 vs 102 -> conflict; convention: CAD wins with an active plan, else BIM, else
incoming, else current.

Verified (05-12-2026): shared-schema npm run build ok, npm run typecheck inside
apps/web-portal clean, node scripts/check-code-health.cjs passed, CRLF intact in
every touched file. Manual scenario for Gregor: import CAD and BIM for the same
floor with different areas and pick the true one (CAD / BIM / manual); confirm a
later import does not overwrite the decision until the decided source value
changes again.

Versions: PLATFORM_VERSION V123 -> V124, mobile unchanged V43, VERSION-HISTORY
entry, this section.
## Section 174: room identity fix - the rooms_pkey incident class made impossible (V125, mobile V43)

Incident 05-12: the database keys rooms by (site_id, room_code) (rooms_pkey)
while the app treats rooms as unique per building + floor + code, so one local
draft with the same code on two floors killed the whole save with the raw
`duplicate key value violates unique constraint 'rooms_pkey'` (masked 409/500,
infinite client retry storm). The server state was clean; nothing in the app
prevented or explained it. V90 backlog item 3, now fixed at every layer with ONE
shared readable message (lib/room-identity.ts):

`Room code X is used both in <building> / <floor> and in <building> / <floor>; room codes must be unique across the whole site.`

1. Server guard: validateSite (app/api/cafm-state/route.ts) rejects any incoming
   state - full POST and delta-merge result alike - whose rooms contain a
   duplicate code within the site, BEFORE the save, as a readable 422; other
   validation failures keep their 400 field-key shape.
2. DB-error translation: supabaseRequest (lib/server/database.ts) keeps the
   rooms_pkey error body on the thrown error (same detection pattern as the
   revision-conflict check), and the POST catch runs roomsPkeyConflictMessage
   over the state about to be saved, extracting the code from the
   `Key (site_id, room_code)=(...)` detail - a real 23505 surfaces readable.
3. Web editor: validateLocationForm (lib/locations.ts; LocationEditor create +
   rename through LocationsWorkbench) enforces site-wide room-code uniqueness
   and names the existing room's building/floor.
4. Import wizard: buildFloorImportApply (lib/floor-import/apply.ts) scans the
   resulting rooms per site on every apply path (new / changed / desks) and
   throws; FloorPlanImportWizard refuses the whole import - never writes poison.
   The V91 prefix guard still runs first and reports renames.
5. Client observe check (V112 pattern): cafm-store scans data.rooms per site on
   every save push and every world apply; a poisoned draft gets a loud
   console.error plus a non-blocking amber banner listing codes and locations.

Verified (05-12-2026): room-identity helpers rehearsed offline (per-site
duplicate -> exact message; rooms_pkey body -> same message; non-pkey errors
untouched); npm run typecheck inside apps/web-portal clean; node
scripts/check-code-health.cjs passed; CRLF intact in every touched file.
Manual scenarios for Gregor: (1) create/rename a room to a code used on another
floor -> readable refusal naming the collision; (2) import a DXF colliding with
existing site codes -> prefixed or refused, never poisoned; (3) after a day, no
rooms_pkey 500s in the Supabase logs.

Versions: PLATFORM_VERSION V124 -> V125, mobile unchanged V43, VERSION-HISTORY
entry, this section.
## Section 175: delta read - the 1-2 second promise without buying anything (V126, mobile V44)

The V116 write-side delta (mobile pushes one WR) never got its read mirror:
when the revision changed, every watcher re-read the full ~3 MB state through
the 51-part cafm_blocks view; on the free tier that read took 30-60s and often
500'd, so checklist answers took minutes to appear on a second device.

Design (locked): a tiny per-revision change log next to cafm_site_revision,
OUTSIDE the strict state schema, so it survives and serves even while the state
is being repaired.

1. Change log: one entry per successful save { revision, changedKinds,
   changedWrIds, deletedWrIds }, capped at the last 200 revisions per site,
   pruned on write (lib/server/sync-log.ts: computeSyncLogEntry is a pure
   per-kind + per-WR JSON diff). Storage choice (noted per brief section 6):
   disk/temporary backends keep a sidecar cafm-sync-log.json; the Supabase
   backend uses the new dedicated table public.cafm_sync_log proposed in
   scripts/supabase-v126-sync-log.sql (idempotent, one transaction, RLS on with
   no policies, service_role-only grants, rollback notes, 9a/9b/9c checks;
   rehearsed offline on embedded PostgreSQL 18.7 - ALL 10 PASS; NOT pasted
   yet). Until the paste, the route probes the table once and falls back to an
   in-memory per-instance ring buffer; clients then fall back to the full GET.
   Both backends always work; nothing here required SQL changes by the agent.
2. Route: GET /api/cafm-state?since=N answers { revision, state: null, delta }
   when the client's revision is inside the contiguous log window (entries for
   every revision since+1..current): delta = { since, changedKinds,
   changedWrIds, deletedWrIds, workRequests: changed rows only, collections:
   whole small (<= 64 KB) changed non-WR collections, complete }. Otherwise
   (first load, older than the window, unknown/too-big kinds) the full state is
   returned exactly as today; the X-CAFM-Revision unchanged fast path is
   untouched. POST appends one log entry per successful save (full and delta
   merges alike), best-effort. Write path, envelope validation semantics and
   the strict stateSchema are unchanged.
3. Web client: poll/live-watch GETs pass since=<known revision>; a complete
   delta patches the local world (lib/sync-delta-read.ts applyDeltaToState);
   incomplete/missing delta -> full GET. [cafm-sync] log lines carry bytes for
   delta vs full.
4. Mobile: the idle poll (nothing drainable) passes since and applies the
   delta to the local IndexedDB stores (lib/sync-delta-read.ts); app start
   keeps the full GET; the V116 push path is untouched. Mobile V43 -> V44
   (version.ts + sw.js cafm-mobile-v44, build-cloud regenerated).

Tests: 3 new V126 cases in apps/mobile-app portal-sync.test.ts (delta applied
with zero full GETs; incomplete delta falls back to full GET; first load uses
full GET) - all pass; the 12 other failures in the file are the pre-existing
WP-7 memory-db shim gap, unchanged.

Verified (05-12-2026): check-code-health passed, web typecheck clean, mobile
type-check shows only the pre-existing TableColumns TS2307, build-cloud ok,
CRLF intact. Manual scenarios for Gregor: (1) answer a checklist step on the
phone -> the PC live-watch shows it within 1-2s and the console shows a KB-size
fetch (filter cafm-sync for "delta read", bytes); (2) mobile-to-mobile within
one 15s poll; (3) an old-revision client falls back to the full GET cleanly.
After pasting scripts/supabase-v126-sync-log.sql the log becomes durable
across restarts (in-memory until then).

Versions: PLATFORM_VERSION V125 -> V126, mobile V43 -> V44, VERSION-HISTORY
entry, this section.

## Section 176: sync control - the administrator's freeze and reload lever (V127, mobile V45)

Section 175 made reads cheap; this section makes the failure mode of the
whole sync pipeline administrable. A poisoned tab used to hammer
/api/cafm-state into 500s with no off switch (the V119 incident). The sync
control is stored OUTSIDE the state save pipeline - next to the revision, same
seam as the V126 change log - so it works exactly when saves are broken.

Design (locked):
1. Control record, one per site plus one global ("*"): { siteId, mode:
   "normal" | "readonly" | "reload", reloadEpoch, message, updatedAt,
   updatedBy, history (cap 50) }. Effective control for a site = its own
   record, else the global record, else normal. lib/server/sync-control.ts.
   Storage: disk/temporary backends keep a sidecar cafm-sync-control.json;
   the Supabase backend uses the dedicated table public.cafm_sync_control
   proposed in scripts/supabase-v127-sync-control.sql (idempotent, one
   transaction, RLS on with no policies, service_role-only grants, rollback
   notes, 9a-9k checks; rehearsed offline on embedded PostgreSQL 18.7 - ALL
   11 PASS; NOT pasted yet). Until the paste, the route probes the table once
   and falls back to an in-memory per-instance record; both backends always
   work and nothing here required SQL changes by the agent.
2. Every /api/cafm-state response - GET full/unchanged/delta, POST, and every
   error body - carries syncControl { mode, reloadEpoch, message }. GET and
   POST refresh the control right after backend resolution, before the
   V94/V126 fast paths, so the signal rides even the few-byte envelopes.
3. POST in readonly mode is refused with 409 "Maintenance mode: editing is
   paused by the administrator: <message>"; reads continue untouched. The
   write lock, envelope validation and the strict stateSchema are unchanged.
4. reloadEpoch: "reload" always bumps it. A client that sees an epoch it has
   not seen runs the V93 reload flow exactly once per epoch: web stores the
   epoch in localStorage (cafm-reload-epoch:<site>), leaves a one-time notice
   (cafm-resync-notice:<site>), removes the three per-site draft keys and
   reloads; mobile stores the epoch in syncMetadata, deletes PENDING
   syncQueue/photoQueue entries (drafts), drops the known revision so the
   next poll is a full GET, and raises a toast. One reload per epoch per
   device; within one poll cycle (1-15 s) fleet-wide.
5. Admin UI: Administration > Sync Control (nav entry in MainLayout), page
   gated to SuperAdmin and the API enforcing the same role server-side via
   resolveRequestActor: scope select including ALL SITES (*), mode radio
   (normal/readonly/reload), message input, window.confirm spelling out the
   effect, stored-records overview and the per-scope audit trail (latest
   first, cap 50, dates DD-MM-YYYY). API: GET/POST /api/cafm-sync-control
   (app/api/cafm-sync-control/route.ts), deliberately outside the state
   pipeline.
6. Web client: lib/sync-control.ts is the single source of truth for the
   storage-key prefixes (STORAGE_KEY/PENDING_KEY/BASE_KEY, imported by
   cafm-store), the per-site control cache (subscribeSyncControl/getSyncControl
   for useSyncExternalStore), the envelope parse and the reload apply.
   lib/cafm-state-request.ts attaches the envelope control on every ok
   response, runs the reload apply, and pre-checks POST readonly locally with
   the same 409 maintenance message. components/common/SyncControlAlerts.tsx
   renders the readonly amber banner and the one-time emerald resync notice
   (and now hosts the V125 room-conflict banner; cafm-store.tsx stays at
   679 <= 685 lines).
7. Mobile: lib/sync-control.ts (getMobileSyncControl/setMobileSyncControl/
   applyMobileSyncControl/applyResponseSyncControl, maintenanceMessage);
   portal-sync.ts response schema carries syncControl, applies it before even
   the unchanged fast path returns, pre-checks POST readonly in request(),
   and the synchronizePortal retry loop never retries a maintenance 409.
   portal-sync.ts kept at 590 <= 600 lines by delegating to sync-control.ts.
   Mobile V44 -> V45 (version.ts + sw.js cache prefix cafm-mobile-v45,
   build-cloud regenerated dist + public/mobile).

Verified (05-12-2026): check-code-health passed, web typecheck clean, mobile
type-check shows only the pre-existing TableColumns TS2307, portal-sync tests
11 pass / 12 pre-existing WP-7 shim failures (unchanged), build-cloud ok,
CRLF intact. Manual scenarios for Gregor: (1) Sync Control > Read-only -> all
devices refuse saves with the maintenance banner within one poll cycle,
reads continue; (2) Force reload -> every open tab/device discards drafts and
resyncs exactly once, resync banner/toast shown; (3) a poisoned tab is healed
by Force reload; (4) the audit trail lists every change with actor and time.
After pasting scripts/supabase-v127-sync-control.sql the control becomes
durable across restarts (in-memory per instance until then).

Versions: PLATFORM_VERSION V126 -> V127, mobile V44 -> V45, VERSION-HISTORY
entry, this section.

## Section 177: Snowdon Towers showcase moves to its own demo site 03-DEMO (V128, mobile V45 unchanged)

The Autodesk Snowdon Towers HVAC showcase (building S01-BL-2) lived in
production 02-ESOC. Its short room codes collide with the 02-S_V1 BIM room
codes under the per-site (site_id, room_code) uniqueness law (308 confirmed
blocked live with the V125 422 banner), and the demo entities polluted
production lists, pickers and analytics. V128 moves the whole building into
the new dedicated demo site 03-DEMO; renaming codes in place was rejected
because renames break the IfcSpace code binding inside the IFC model.

Design (locked 06-12-2026):
1. shared-schema: "03-DEMO" is a new member of the closed PLATFORM_SITE_IDS
   enum (SITE_LABELS "03-DEMO - Demo & Training", SITE_CITIES virtual entry;
   LEGACY maps untouched). dist rebuilt. Site selectors, ALL_SITES and
   seedAccessProfiles pick it up automatically; the mobile app needed no
   change (its site lists are PLATFORM_SITE_IDS-driven and seeding goes
   through seedSiteData), so the mobile version stays V45.
2. apps/web-portal/lib/snowdon-seed.ts: withSnowdonShowcase(data,
   requestedSite?) now seeds ONLY into 03-DEMO and NEVER into 02-ESOC;
   idempotent per entity and coordinated with sb-building-seed on equipment
   codes as before. New exports: SNOWDON_SEED_SIGNATURE (stable signature
   keys - room code OR name+level because an earlier migration remapped the
   short codes to 10-digit ones, asset IfcGlobalIds, WR ids, freeze id) and
   removeSnowdonShowcase(data, site). stripSnowdonSeedFromSource is the
   defensive strip wired into the scopeData chain: on every 02-ESOC scope pass
   it drops EXACTLY the seed signature (12 rooms, 11 floors, 10 assets by
   GlobalId, 5 WR ids, the freeze, their PM orders and bimElementLinks) and
   nothing else - the resurrection trap is closed because the seed guard now
   targets 03-DEMO.
3. scripts/move-snowdon-to-demo-site.cjs: one-off ops script (plain CJS, <=600
   lines, DRY-RUN by default, --apply saves both sites through the normal
   state pipeline with preflight timestamped backups of BOTH states into
   C:\Projects\cafm-state-backups; offline rehearsal via --state-file /
   --demo-file / --out-dir; idempotent - a second run is a no-op). It moves
   every remaining S01-BL-2 entity from 02-ESOC into 03-DEMO (rooms, floors,
   building, equipment, desks, WRs, freezes, PM schedules, missionEvents,
   cifmPeople, onboarding requests, audit campaigns/findings/inspections and
   any other collection referencing the building), retargets site fields,
   re-points remapped seed room codes to the clean IFC-bound codes, COPIES the
   PM blueprints referenced by moved schedules plus the active Mechanical ones
   (validation needs the blueprint present; 02-ESOC keeps its own), and
   bootstraps 03-DEMO (seedData + scopeData), merges, then re-runs scopeData
   so the showcase re-seeds with collision-free equipment codes and full PM
   orders. The exact seed signature is stripped from 02-ESOC and regenerated
   in 03-DEMO. The seed modules are bundled at runtime with esbuild into
   os.tmpdir() - nothing is written into the repo.
4. BIM viewer: resolveModelFile falls back to the bundled
   public/bim/S01-BL-2.ifc.gz by building id for ANY site, so the 3D model
   resolves under 03-DEMO unchanged - no file rename needed.
5. No Supabase SQL was required: a new site id is handled on demand by the
   state pipeline (cafm_blocks rows + cafm_site_revision are created on first
   save).

Step 0 scan (read-only, freshest local copy of live 02-ESOC, revision 115):
S01-BL-2 = 1 building, 14 floors (11 seed + 3 legacy), 18 rooms (12 seed, 9
of them remapped to 10-digit codes, + 6 legacy S01-B2-*), 62 equipment (10
BIM-linked seed assets codes 0000000049-58 + 52 legacy), 6 WRs, 2 freezes,
16 PM orders, 10 bimElementLinks, plus 1 missionEvent, 3 cifmPeople, 1
onboarding request, 3 audit campaigns, 5 findings, 18 inspections referencing
the building. 02-S_V1.ifc.gz carries 275 IfcSpace codes; the intersection
with the live S01-BL-2 codes is exactly {308, 309} - the definitive
blocked-rooms list for the later BIM import mission (V128 imports nothing).
Expected post-move counts from that scan: 02-ESOC rooms 394 -> 376, floors
35 -> 21, equipment 536 -> 474, WRs 784 -> 778; 03-DEMO gains the building,
all of the above, and the regenerated showcase.

Offline rehearsal against a copy of the live state (script --apply
--state-file ... --out-dir ...): ALL 22 CHECKS PASS - (1) the strip removes
exactly the seed signature and nothing else; (2) 03-DEMO regenerates the
building + 12 IFC-bound rooms + 10 BIM-linked assets on real IfcGlobalIds +
10 links + 5 demo WRs 2026990001-2026990005 + the seed freeze + 10 PM orders,
while the 6 legacy rooms / 52 legacy assets / 6 legacy WRs / legacy freeze /
6 legacy PM orders move with all references intact; (3) post-move 02-ESOC
contains ZERO S01-BL-2 references; (4) two scope passes afterwards do not
re-create anything in 02-ESOC and keep the showcase intact in 03-DEMO
(resurrect guard); (5) the bundled S01-BL-2.ifc.gz resolves for 03-DEMO;
(6) room-code uniqueness, the users AssignedSiteIds rule, governance
(locked overrides), sanitizeStateForSite and the full scopeData chain pass on
both resulting states; (7) a second script run is a no-op.

Verified (06-12-2026): check-code-health passed, shared-schema build + web
typecheck clean, mobile type-check shows only the pre-existing TableColumns
TS2307 (mobile untouched), build-cloud ok, CRLF intact.

Live sequence for Gregor: backup-state BEFORE deploy; deploy V128; run
node scripts\move-snowdon-to-demo-site.cjs (dry-run, review the printed
inventory), then --apply; verify 02-ESOC Room Registry has no S01-BL-2, the
site selector shows 03-DEMO with the demo building, BIM model, asset colors,
WRs 2026990001-2026990005 and the freeze, 02-ESOC badge counts drop, sync
still works.

Versions: PLATFORM_VERSION V127 -> V128, mobile stays V45, VERSION-HISTORY
entry, this section.

## Section 178: sync reliability - sync log insert fix, live-watch coverage, immediate mobile push, delta apply value fix (V129, mobile V46)

Live evidence 06-12 (V127): delta reads worked (8-22 KB envelopes, revisions
158-162), but `cafm_sync_log` held only 3 rows with max revision 158 - the route
was serving deltas from the in-memory fallback while table INSERTs silently
failed. First-answer latency was ~10 s because the WR Details Popup never
engaged the V116 1-second live-watch. A phone checklist correction (Yes -> No)
showed on the laptop PWA as "Corrected by ..." but kept the old value. The delta
log line printed from == to, and a same-floor room rename repeated the same
location twice.

Step 0 root cause (code trace + offline repro on embedded PG, exact V126 schema;
/tmp/v97-rehearsal/step0-v129.cjs): route.ts fired appendSyncLog fire-and-forget
and sync-log.ts caught every error and latched `supabaseLogAvailable = "no"` on
ANY failure, so one transient blip (the 11:54 concurrent-save 500 window)
permanently switched the instance to the in-memory log - the table froze at 158
while 159-162 were served from memory. Two more silent paths: supabaseRequest
maps 409 -> null and the upsert never checked the result; the log write had no
retry unlike the save path (supabaseRequestWithRetry).

Fixes (locked):
1. lib/server/sync-log.ts: the Supabase table is the PRIMARY, VERIFIED path.
   appendSupabaseLog retries gateway blips, treats a null (409) upsert as a
   failure, and re-selects the row to verify it exists. Only definitive errors
   (table missing / permission denied) latch the probe off; transient errors log
   at error level and set a degraded flag while the in-memory ring buffer serves -
   and the NEXT write retries the table (no permanent silent fallback). Every
   /api/cafm-state response carries syncLogMode ("supabase" | "memory") in the body
   plus the X-CAFM-SyncLog header as the visible degraded-mode marker.
   Embedded-PG rehearsal of the exact Step 0 scenario: ALL 8 PASS.
2. PMWorkRequestPopup registers setLiveWatch on mount (all tabs, incl. Checklist):
   an open WR view means 1 s polls and liveWatch: true in the delta log line.
   Rehearsal: ALL 5 PASS (idle ~2500 ms, live ~1000 ms, refcounted, ON/OFF lines).
3. Mobile: checklist answers / WR edits fire engine.syncAfterChanges IMMEDIATELY -
   the 700 ms setTimeout debounce (throttled to ~1 min in a locked phone tab) is
   removed. Queue + conflict handling unchanged; no continuous background polling.
4. D.4 fix: the delta apply was already correct at the sync layer (whole-WR put;
   new shipped regression test in portal-sync.test.ts asserts value + previousValue
   + lastCorrectedBy update on the second client). The bug was in MobileChecklist:
   wr.ChecklistResults was copied into useState once, so remote corrections updated
   the "Corrected by" line (read from the live prop) but not the displayed value.
   The component now adopts remote ChecklistResults when they differ from the local
   baseline (local saves update the baseline, so local edits are never clobbered).
5. cafm-store.tsx delta log line captures the pre-apply revision: from/to honest.
6. Mobile in-app sync event log: lib/sync-events.ts ring buffer (last 20 events:
   time, level, message, data), fed by syncLog(), rendered as a collapsible
   "Sync log" in the drawer's sync section - phone debugging without DevTools.
7. lib/room-identity.ts roomCodeConflictMessage (single source for route guard,
   DB-error translator, location editor, import engine, client observe): same
   floor -> "already used by another room on <bl> / <level> (\"<name>\")" instead
   of repeating the same location twice.

Mobile V45 -> V46 (version.ts + sw.js cache prefix cafm-mobile-v46, build-cloud
regenerated). Verified (06-12-2026): check-code-health passed, web typecheck
clean, mobile type-check shows only the pre-existing TableColumns TS2307,
portal-sync tests 12 pass / 12 pre-existing WP-7 shim failures (unchanged, new
V129 D.4 regression passes), build-cloud ok, CRLF intact. No Supabase SQL needed.

Versions: PLATFORM_VERSION V128 -> V129, mobile V45 -> V46, VERSION-HISTORY
entry, this section.

## Section 179: PostgREST empty-body upsert fix (V130, mobile V46 unchanged)

Live evidence 06-12 (V127): every POST /api/cafm-sync-control answered 500 in the
browser console, yet every control write landed in SQL (mode=normal at 13:06:55;
freeze banner, reload flow and audit trail all worked). Root cause:
supabaseRequest() (lib/server/database.ts) ends with `return response.json()` on
ANY 2xx response, and real PostgREST answers a
`Prefer: resolution=merge-duplicates,return=minimal` upsert with 201 and an EMPTY
body - so response.json() threw "Unexpected end of JSON input" and the route
mapped that to a 500 AFTER the row was already written. Both upsert callers were
affected: lib/server/sync-control.ts writeAll (the live V127 bug) and
lib/server/sync-log.ts appendSupabaseLog (V129 code) - deploying V129 unfixed
would have made every sync-log write throw and latch the degraded in-memory mode.

Fix (locked, server-side only): both upsert callers now send
`resolution=merge-duplicates,return=representation`, so PostgREST returns the
upserted row and response.json() parses fine. supabaseRequest itself is
deliberately unchanged - returning null for empty bodies would collide with the
V129 rule "null upsert result is a failure" (the 409 mapping). The prune DELETE
already used the default Prefer and parses fine; untouched. Mobile code unchanged
(mobile stays V46).

Rehearsal (embedded PG, exact V126/V127 schemas; the REAL database.ts bundled
with only fetch emulated, so the gateway answers return=minimal POSTs with 201 +
empty body exactly like real PostgREST): ALL 14 PASS - R0 reproduces the live bug
(empty body -> .json() throws); R1-R8 rerun the V129 sync-log scenarios against
the realistic gateway (healthy writes verified in PG; transient 500 = loud error
+ degraded memory + next writes recover; 409-upsert = loud failure; dropped table
latches off loudly); R9 the fixed upsert succeeds with no throw and the verify
re-select passes; R10 writeSyncControl returns the record with no empty-body
throw; R11 applying the same control twice is idempotent (history grows by one,
reload_epoch stable in normal mode, bumps only for reload) and the row persists.

Verified (06-12-2026): check-code-health passed, tsc clean in shared-schema and
web-portal, mobile type-check shows only the pre-existing TableColumns TS2307,
build-cloud ok, CRLF intact. No Supabase SQL needed.

Deploy order stays with Gregor: first push ships V128 (Snowdon), the second push
ships V129 + V130 together (sidebar shows V130), then the latency / sync-log
verification runs on V130 - cafm_sync_log count/max should now climb with every
save.

Versions: PLATFORM_VERSION V129 -> V130, mobile stays V46, VERSION-HISTORY
entry, this section.

## Section 180: Snowdon move cross-site guard fixes + mobile photo attachment fix (V131, mobile V47)

Mission A - scripts/move-snowdon-to-demo-site.cjs now passes every live-route
guard, rehearsed end-to-end against a LOCAL real web-portal (surgery backup
loaded into 02-ESOC on a wiped disk backend; never against production):
1. Audit referential integrity: the route validates auditFindings /
   auditInspections / auditImports against the auditCampaigns of the SAME state
   (campaignId must exist). A campaign that also covers other buildings now
   STAYS in 02-ESOC with S01-BL-2 removed from buildingIds and is COPIED into
   03-DEMO under the same id (siteId re-scoped); only a Snowdon-only campaign
   moves entirely and cascades all of its findings/inspections/imports.
2. Terminal PMs (100% Closed / 27% Cancelled) are pinned by wr-governance:
   removing one from a site is a 403 and creating a new terminal PM in another
   site is a 403. They stay in 02-ESOC deep-equal (logged as pinned), only
   non-terminal WRs move to 03-DEMO.
3. Cross-site PMS guard: the demo seed allocates showcase PM orders from the
   demo's own watermark, colliding with other sites' ScheduleIds - every demo
   schedule id that exists at another site (and is not already stored in
   03-DEMO) is renumbered above the global max and deep-remapped (WR links,
   suppressions, etc.).
4. Write order: the stripped 02-ESOC is POSTed FIRST (with 409 re-get/restrip),
   then 03-DEMO; if the demo write fails, a ROLLBACK re-POSTs the original
   02-ESOC state. Copied blueprints keep being renumbered above the GLOBAL CB
   max so the CB-prefix guard passes.
Rehearsal (all PASS): R1 zero S01-BL-2 references left in 02-ESOC except the 4
governance-pinned terminal PMs; R2 demo POST ok (revision 1); R3 demo showcase
intact (19 rooms, 62 equipment, 7 WRs, 16 PMS orders, 10 BIM links, split
campaign copies scoped to S01-BL-2 with 5 findings + 18 inspections); R4
sabotaged demo POST -> automatic rollback restored 02-ESOC to its original
content, 03-DEMO untouched; R5 no cross-site CB-prefix or PMS collisions, all
references remapped; R6 zero _-prefixed keys in the POSTed state; a second
--apply run is an idempotent no-op.

Mission B - mobile photo attachments: Attachments on a work request survive the
full POST, delta POST, GET ?since= delta and full GET round-trips through the
real route (repro against the local server), and the web portal renders them
(PMDocumentsPanel, WRActivityTimeline). Locked by the "V131 photo attachment
regression" test in apps/mobile-app/src/lib/portal-sync.test.ts (it uses
db.getAll("syncQueue") + synchronizePortal directly instead of engine.syncNow()
to avoid the pre-existing WP-7 tx.store.index shim failures).

Verified (06-12-2026): check-code-health passed, tsc clean in shared-schema and
web-portal, mobile type-check shows only the pre-existing TableColumns TS2307,
vitest 13 passed / 12 pre-existing WP-7 failed (the V131 test passes),
build-cloud ok, CRLF intact. No Supabase SQL needed.

Versions: PLATFORM_VERSION V130 -> V131, mobile V46 -> V47 (sw.js cache
cafm-mobile-v47), VERSION-HISTORY entry, this section.

## Section 181: sync performance and conflict safety (V132, mobile V48)

Why (live 06-12, UTC): every save POSTed the full ~3 MB site state through
/rpc/cafm_save_state - phone delta pushes of 11 KB took 26-37 s, a web comment push
ran ~50 s then 500 (Supabase 520), 55P03 lock timeouts and gateway 504s came from
concurrent full-state saves; the 409 path waited a fixed 200 ms with no jitter/cap/
log line (livelock storms); mergeUserEdits could silently drop a server-side photo;
and the mobile delta fast path fell back to the full sync for photos or a 2nd WR.

1. SERVER per-collection save split. The route computes the stored-vs-next diff (the
   sync-log entry it already builds) and lib/server/partial-save.ts POSTs
   /rpc/cafm_save_state_partial with only the changed kinds. workRequests - the huge
   kind (~2 MB) - goes as p_wr_rows / p_wr_deleted: per-row upsert by (site_id,
   wr_id) with the replaced row's seq preserved, so one comment save moves a few KB.
   The RPC (scripts/supabase-v132-partial-save.sql, REHEARSED OFFLINE on embedded PG
   with the full V44..V127 chain - applied twice, 12/12 PASS, service_role-only
   EXECUTE; Gregor pastes it AFTER the V132 push) takes the advisory lock, carries
   over every stored kind absent from p_blocks, inserts the cafm_sync_log row in the
   SAME transaction (ON CONFLICT DO NOTHING + prune to 200), delegates to the
   UNCHANGED 4-arg cafm_save_state (revision check + per-kind skip-unchanged guards)
   and then applies the WR rows - one transaction end to end. Deploy-safe in both
   directions: on a legacy DB PostgREST answers the unknown args with 404/PGRST202
   and the route falls back to the classic full-state cafm_save_state (rehearsed).
   The V129/V130 supabaseRequest rules are untouched (409->null is a failure,
   return=representation upserts); only a status marker was added to its 404 error.
   Rehearsal R1: one comment save -> RPC body 5.5-10 KB instead of 3.1 MB, p_blocks
   empty + 1 wr row, revision +1, sync_log row in the table.
2. WEB conflict safety. lib/conflict-backoff.ts: on 503 / 409 "state changed" the
   store waits min(10 s, 500 ms * 2^n) * (0.5 + random) - jittered exponential
   backoff - logs ONE [cafm-sync] line per conflict (attempt + delayMs + revision),
   and after 8 attempts escalates to the existing stuck banner instead of fighting
   forever. Rehearsal R2: delay shape + cap unit-verified; two clients racing the
   real route converge (loser gets 409 -> backoff -> reload -> retry), both edits
   land, no livelock.
3. MOBILE delta widening. tryDeltaPush now sends ALL queued WR_UPDATE/WR_ASSIGNMENT
   items in ONE delta POST (the server deltaPayloadSchema takes the array and
   applySyncDelta merges by WR_ID), and pending photos ride inside the WR rows
   (Attachments + ChecklistResults photoPaths, built exactly like the full path).
   Photo-only WRs (no queued mutation for that WR) and non-WR mutations (audit
   findings, inspections) keep the full-sync fallback. Locked by regression tests in
   portal-sync.test.ts. Rehearsal R4: two WRs + one photo -> a single ~16-19 KB POST,
   queue drained, mutation ids stored server-side.
4. MERGE photo-safety - LOCKED DECISION: in the auto-heal merge a dirty local WR
   still wins the record (unchanged semantics), but wr.Attachments are UNIONED with
   the server-side attachment winning on id conflicts (mergeAttachmentsServerWins in
   lib/state-merge.ts, applied in BOTH mergeWorkRequests and mergeUserEdits). A
   dirty WR can therefore never silently drop server-side changes it does not know
   about - specifically photos. Rehearsal R3: A pushes an attachment; B merges from a
   pre-attachment base with a dirty comment; the merged WR carries both and the
   attachment survives on the server after B's push.

Rehearsal summary (local dev server + mini-PostgREST gateway over embedded PG with
the exact V44..V132 schema, surgery backup seeded): R1 PASS (changed-kinds-only
writes captured in the gateway log), R1b PASS (legacy 404 fallback), R2 PASS, R3
PASS, R4 PASS, R5 PASS (oversized kind -> complete=false -> full-state GET; oversized
RPC rejected atomically, 413 Stage-B message byte-identical), R6 PASS (504 blip:
one bounded retry, exactly one sync_log row; committed-then-504: 409, no double
apply), R7 PASS (409-null on the log upsert -> memory mode, recovers), R8 PASS (all
upserts return=representation). SQL rehearsal: 12/12 PASS (idempotent double apply,
partial semantics, conflict rollback incl. the log row, ACL).

Verification after Gregor deploys (his checklist): sidebar V132, phone V48; comment
save phone->web and web->phone in <= 5 s; sync_log count/max climbs with every save
and Sync Control Apply returns no error; two devices editing the same WR: banner or
merge, never a war; a photo added by one device survives the other's edit. Paste
order: push + Render deploy FIRST, then scripts/supabase-v132-partial-save.sql in the
Supabase SQL editor (until pasted, the route uses the full-save fallback).

Versions: PLATFORM_VERSION V131 -> V132, mobile V47 -> V48 (sw.js cafm-mobile-v48),
VERSION-HISTORY entry, this section.

## Section 182: read-side split, true partial save, timeouts, 409 rebase, sync visibility (V133, mobile V49)

Why (live 07-12, UTC): the V132 partial RPC still carried over every absent kind and
delegated to the unchanged 4-arg cafm_save_state with the COMPLETE ~3 MB state, so the
database still read and wrote the full state per save (gateway 504 blips on
/rpc/cafm_save_state_partial 07:40/07:42). EVERY cafm-state request loaded the full
state from Supabase (1 s live-watch polls, 15 s mobile polls, every push) - a phone
answer took ~60 s to appear on web with liveWatch on. Web pushes were silent on
success AND on hang (no AbortSignal on supabaseRequest, no client push timeout, and
the partial RPC advisory lock could queue a site behind a hung save). A 409 retry
loop that never re-read and never rebased livelocked into the stuck banner
08:23:08-08:24:47 on 02-ESOC while the save itself had landed inside rev 203.

1. DB (scripts/supabase-v133-partial-save.sql, idempotent, service_role-only EXECUTE,
   NOT pasted - Gregor pastes AFTER the V133 push; rehearsed offline on embedded PG with
   the full V44..V132 chain, applied twice, ALL PASS): cafm_save_state_partial is
   rewritten to write ONLY the kinds present in p_blocks ITSELF in ONE transaction -
   try-lock (pg_try_advisory_xact_lock; 55P03 "cafm save lock busy" instead of
   queueing behind a hung save), revision guard, per-kind writes (typed kinds via their
   cafm_*_store_rows helpers, blob kinds upserted into cafm_blocks_store; absent kinds
   byte-identical), per-WR p_wr_rows/p_wr_deleted upserts, the cafm_sync_log row in the
   SAME transaction, revision bump. NO delegation to the 4-arg cafm_save_state on the
   partial path; the legacy RPC stays untouched for old clients (deploy-order safe: on
   a pre-paste DB the unknown args 404 and the route falls back to the full save).
   Attribution: cafm_sync_log gains actor/source columns (add column if not exists,
   existing rows backfill to 'unknown'/'legacy') and the RPC takes NEW p_actor/
   p_source parameters WITH DEFAULTS 'unknown', so the already-deployed V132 route
   calling with the old 7 arguments still resolves and works after the paste.

2. ROUTE read-side (apps/web-portal/lib/server/state-cache.ts): a per-instance in-memory
   cache of the parsed database keyed by the revision signature - ONE cheap
   /cafm_site_revision query per request decides cache hit vs full reload (single Render
   instance is documented). V126 wire semantics are identical on the client: unchanged
   envelope, in-window delta, out-of-window full GET. noteSiteSaved() adopts the new
   revision into the cache after every successful save, so the next poll/delta read
   fetches NO block rows at all. Timeouts + write logging: every Supabase call carries
   AbortSignal.timeout (CAFM_SUPABASE_TIMEOUT_MS, default 120 s - long enough for the
   legacy big RPC); the single 502/503/504 retry and the V129 409->null rule are
   unchanged. Lock-busy (55P03 body) maps to a clean retryable 503, a gateway timeout
   to a clean 504 (the save was NOT applied). appendSyncLog runs AFTER a successful
   save so the RPC attributed sync_log row wins. lib/server/save-log.ts emits ONE
   Render log line per WRITE and none per read: [cafm-save] site=<id> actor=<name>
   source=<web|mobile|script> rev <old>-><new> kinds=<list> wrs=<n> bytes=<n> ms=<n> on
   success, [cafm-save-conflict] site=<id> actor=<name> base=<rev> current=<rev> on a
   refused save; the Supabase-failure line gains site + rpc + ms.

3. WEB store (lib/push-visibility.ts, lib/conflict-rebase.ts, cafm-store.tsx): every push
   logs a start line, "push slow, still waiting" at ~15 s, and "push ok" with duration +
   from->to revision (all [cafm-sync] prefixed, carrying actor + kinds); failures keep
   the existing visible error path. On any 409 the store re-reads the server state (delta
   when in-window against the acknowledged base, else full), REBASES the pending save
   onto the fresh revision with the auto-heal merge WITHOUT baseline (server-wins
   Attachments union + dirty-WR kept, so concurrent changes never throw on this path),
   logs "rebased onto revision <n>, retrying", and only then retries - a retry that
   re-sends the same payload at the same revision is a bug. The V132 jittered backoff
   stays for pacing only; past the cap the existing stuck banner shows. The push success
   handler atomically adopts the returned revision and clears pending; if processing a
   success response throws, the outcome is UNKNOWN - the store re-reads and never
   re-pushes at the old base. The rebase detects "my change is already on the server"
   (the 08:23 silent-success case) and clears pending instead of double-saving.

4. MOBILE (V48 -> V49, sw.js cafm-mobile-v49): request() sends X-CAFM-Client: mobile
   so the route records source=mobile; the delta fast path (sync-delta-push.ts) takes an
   optional rebase callback (sync-rebase.ts): on 409 it re-reads the full server state,
   3-way merges each pending WR onto its server row, drops WRs already equal on the
   server, logs "rebased onto revision N, retrying", retries at the NEW revision, and
   when everything already landed adopts the revision and clears the queue WITHOUT a
   POST. synchronizePortalOnce logs one drawer line per poll with actor+revision:
   "poll: unchanged", "delta read applied (from <a>, to <b>, <n> wrs)", "full sync",
   "queue drained". The 15 s foreground poll (60 s after failures) is unchanged.

5. ATTRIBUTION GOAL: one read-only query reconstructs a morning -
   select revision, actor, source, changed_kinds, changed_wr_ids, created_at from
   cafm_sync_log where site_id='02-ESOC' order by revision desc limit 10; - plus a Render
   log grep of [cafm-save] / [cafm-save-conflict]. source = web|mobile|script (the
   X-CAFM-Client header; default web).

NOT in scope (unchanged): same-WR last-writer-wins policy, the sync-control route
full-state actor read, any Supabase plan change.

Rehearsal (real dev route on :3000 + mini-PostgREST gateway + embedded PG with the full
V44..V133 schema, surgery backup seeded): V132 R1-R8 re-run ALL PASS. V133 R9-R15 ALL 36
PASS: R9 partial save touches ONLY the changed kinds tables (gateway write log + PG
table hashes; absent kinds and blobs byte-identical), WR rows applied, rev+1, exactly one
attributed sync_log row; R10 in-window delta read served with ZERO block reads on a warm
cache, unchanged and out-of-window envelopes identical to V126; R11 hung gateway ->
server timeout fires (~8 s in rehearsal), ONE clean 504, next save NOT blocked (lock
released); R12 push start / still-waiting / ok lines with actor+revision+ms; R14 409
rebase: stale push 409s with the server revision, re-read + "rebased onto revision N,
retrying", retry at the new revision lands, BOTH edits on the server, repeat-fire (3
interleaved pushes) converges without the stuck banner, invisible-success detected on
re-read (alreadyOnServer) with NO duplicate POST; R15 web vs mobile vs legacy saves
produce distinct actor/source rows, pre-V133 rows show the backfilled
unknown/legacy, [cafm-save]/[cafm-save-conflict] lines verbatim in the server log;
R13 mobile poll/drawer lines present. SQL rehearsal: idempotent double apply, 9a-9d,
conflict rollback, try-lock 55P03, 7-arg compat call via defaults, service_role-only
EXECUTE - ALL PASS.

Verification after Gregor deploys (his checklist): sidebar V133, phone V49; web comment
save shows push start + push ok lines within seconds (headline 1-2 s); phone -> web
with the WR popup open in single-digit seconds; two phones see a change within ~15-20 s;
a two-device conflict race shows "rebased onto revision <n>" and the loser edit lands,
no same-revision retry loop; idle devices produce no 40001 storms; no more 504/lock-
timeout family in the Supabase log during normal use; the one-query attribution select
answers who wrote what per revision. Paste order: push + Render deploy FIRST, then
scripts/supabase-v133-partial-save.sql in the Supabase SQL editor (until pasted, the
route uses the full-save fallback and old rows keep the backfilled defaults).

Versions: PLATFORM_VERSION V132 -> V133, mobile V48 -> V49 (sw.js cafm-mobile-v49),
VERSION-HISTORY entry, this section.

## Section 183: DB truth, field-level timestamped edits, pure-mirror cache (V134, mobile V49 unchanged)

Why (live 07-12, UTC): the V133 per-instance cache diverged from the DB - a phone
pushed revisions 206-211 whose content the DB does NOT contain (whole-table scans)
while web and mobile displayed it; 18 ghost FJs reached the DB via Gregor's own web
pushes after a failed tester save leaked records into the route cache; one web
comment push carried 283-285 KB with wrs=7 (rider WRs never edited). LOCKED MODEL
(Gregor's verdict): small field-level edits with millisecond timestamps go to the DB;
the DB applies them in order; devices fill from the DB. VALUE fields: last-writer-
wins by SERVER RECEIVE time (device clocks are advisory tiebreaks only). LIST fields
(comments/Activity, photos/Attachments, QA entries): UNION by stable id, never
replace. The V132 same-WR whole-record LWW policy is SUPERSEDED by this.

1. CACHE = PURE MIRROR (apps/web-portal/lib/server/state-cache.ts): the cache may be
   written ONLY from (i) a confirmed DB read and (ii) a save the DB confirmed
   (PostgREST success with Prefer return=representation, the V130 rule) - never from
   an incoming push payload and never on a failed save. After ANY failed save
   (409/5xx/timeout) the route calls invalidateStateCache(), so the next read
   re-hydrates from the DB. Save-time diffs are computed against DB-confirmed state
   only. Property: wiping the cache never changes what clients see, except removing
   ghost data.

2. SYNC LOG TRUTH (scripts/supabase-v134-sync-log-truth.sql, idempotent, SAME 9-arg
   signature as V133 so the deployed route works before/after the paste,
   service_role-only EXECUTE, written NOT pasted - Gregor pastes AFTER the V134
   push; rollback = re-paste supabase-v133-partial-save.sql): the partial RPC derives
   cafm_sync_log.changed_wr_ids / deleted_wr_ids from the ACTUAL row diffs of the WR
   upsert/delete (RETURNING + IS DISTINCT FROM), never from the payload's claims; a
   save that writes nothing records no ids. The route's fallback sync-log append now
   uses resolution=ignore-duplicates, so the RPC's in-transaction attributed truth
   row (actor/source included) is never overwritten.

3. FIELD-LEVEL PATCH ENVELOPE: the delta payload may carry wrPatches:
   [{ wrId, set: { field: { value, at } }, append: { listField: [items] } }] alongside
   the existing workRequests/deletedWrIds/collections (all backward compatible).
   lib/wr-patches.ts is shared by client and route: buildPatchDelta (web push: patches
   for the dirty WRs only, whole records only for locally created WRs - riders never
   flush), recordToPatch (whole record -> patch set), applyWrPatches (server merge:
   value fields LWW by server receive order, list fields UNION by stable id with the
   V132 server-wins Attachments rule, no-op patches leave the row untouched so a
   no-op save writes nothing), applyDeltaPatches (route: wrPatches + translated
   whole-record workRequests, then Stage B collections/deletes).

4. MOBILE V49 COMPATIBILITY: the wire is unchanged - the delta fast path's whole-
   record workRequests are translated server-side into patch sets stamped at push
   receive time and run the SAME merge, so a phone push can no longer wipe another
   device's comment/photo. No mobile code change, no version bump (stays V49 /
   cafm-mobile-v49).

5. V133 INTACT: push visibility lines, 409 rebase + atomic success registration,
   AbortSignal timeouts, [cafm-save]/[cafm-save-conflict] lines, attribution columns,
   V126 wire semantics (unchanged/delta/full), V129 409->null rule, V130
   return=representation rule, single 502/503/504 retry - all unchanged.

Rehearsal (real dev route on :3000 + mini-PostgREST gateway + embedded PG with the
full V44..V134 schema, surgery backup seeded): R16 cache purity (failed save -> cache
invalidated, next GET re-reads blocks from the DB and returns DB truth, not the
failed payload; confirmed save -> cache hit with zero block reads), R17 leak kill
(ghost save fails midway, second actor's read and push never see/flush it), R18
race replay (different fields both survive; same field -> later server-received wins;
mobile whole-record push unions the web comment), R19 payload (one comment push =
one 296-byte patch, wrs=1, riders not flushed), R20 sync-log truth (changed ids =
actual DB diff, no-op -> [], ignore-duplicates append), R21 mobile whole-record
compat. R22 regression: the V133 R9-R15 suite re-run ALL 36 PASS, V126 conditional-
GET semantics unchanged. SQL rehearsal: 7/7 PASS.

Verification after Gregor deploys (his checklist): sidebar V134; EXPECTED NOT A BUG -
the deploy wipes the cache, so the ghost race phone data vanishes from all devices
(it was never in the DB); Test D race repeated -> both edits on all devices, loser
logs 'rebased onto revision <n>'; web comment save shows wrs=1 and KB-scale bytes in [cafm-save];
phone<->web within 5-10 s; attribution query unchanged. Paste order: push + Render
deploy FIRST, then scripts/supabase-v134-sync-log-truth.sql in the Supabase SQL
editor. Run the battery in a quiet window (no ESA testers active, or Sync Control
readonly).


Post-release fixes (V134.1, web-portal only, mobile stays V49, no SQL):

- 409 rebase convergence + client merge semantics (live wedge 07-12 ~11:50Z):
  state-merge.ts no longer throws on concurrent same-record/same-field changes -
  dirty fields overlay the server copy, dirty WRs keep the local edit with ALL list
  fields UNIONED by stable id (Attachments server-wins), and the dirty WR is re-pushed
  as field patches with the server receive-time LWW as final arbiter. The 409 rebase
  (conflict-rebase.ts) adopts the fresh revision + acknowledged + pending base and
  logs 'rebased onto revision <n>, retrying'; a retry at the same base revision is a bug
  (rehearsal detector). A rebase that cannot complete fails loud; the conflict cap
  remains the bounded safety valve, the stuck banner is reserved for 400/401/403/422.
  Success registration is atomic: the returned revision is adopted and pending
  cleared before any other push; a response-processing throw means UNKNOWN ->
  re-read, detect already-saved, clear pending, never duplicate.
- Payload diet part 2: record-shaped delta collections (fjNotifications etc.) travel
  as collectionRecords (changed records only, upsert/append by id) instead of whole
  collections; the route applies them as appends (wr-patches.ts applyDeltaPatches).
  Rehearsed on a 150-notification site: a comment push is 512 bytes with wrs=1 (live
  anomaly was 212,678 bytes).
Versions: PLATFORM_VERSION V133 -> V134, mobile unchanged V49 (sw.js cafm-mobile-
v49), VERSION-HISTORY entry, this section.

## Section 184: live battery script (test autonomy) + typed work request tables, stage 1 (V135, mobile V49 unchanged)

Why (Gregor's direction, 07-12): (1) TEST AUTONOMY - the manual battery made Gregor
the test instrument; human-run tests produce half-true results. A repo script now
runs the battery against the LIVE app through the public API and prints ONE
evidence block; his job becomes "run one command, paste one block". (2) TYPED
DATABASE - every record table stored the truth twice (typed columns + data jsonb
as load-side source of truth), the exact bug class behind the payload-vs-DB drifts.
Verdict: make everything precise in the database; JSON only where it is genuinely
the right shape.

1. LIVE BATTERY SCRIPT (scripts/cafm-battery.mjs): public-API-only live instrument
   (no service key, no Supabase). Modes probe (read-only), battery (tests A-E with
   its own marked records), clean (deletes only its own records). Ownership marker:
   cafmBatteryScript="cafm-battery-v135" + Description prefix "SCRIPT TEST" + strict
   synthetic WR_ID in 2026990000-2026999999 (reserved range above the normal
   high-watermark: never remapped by the 10-digit ID migration, never collides with
   real allocations). The battery implements the client rebase loop (on 409 re-read
   and retry at the fresh base; a same-base retry counter must stay 0). Report =
   one fenced block per run + two named sync_log SQL placeholders. Config via
   --url/--site/--token or CAFM_API_BASE_URL/CAFM_SITE_ID/CAFM_SYNC_TOKEN.

2. TYPED-DB STAGE 1 (scripts/supabase-v135-wr-typed.sql, written NOT pasted):
   work_requests + deleted_work_requests promoted to 105 typed columns (all 45
   jsonb-only keys typed; jsonb for array/object keys per V55-V58, text/numeric/
   boolean for scalars). cafm_wr_json/cafm_dwr_json rebuild the wire JSON from typed
   columns; the cafm_blocks view WR/DWR branches use them; cafm_save_state (4-arg)
   and cafm_save_state_partial (9-arg, same signature - deploy-order safe) write
   typed columns only; the V134 sync-log truth WHERE compares to_jsonb(row) minus
   the shadow. data jsonb renamed to shadow cafm_wr_data_legacy /
   cafm_dwr_data_legacy (still written each save, dropped next batch). READ PATH
   RULE: known keys come from typed columns only; the shadow is read solely as an
   escape hatch for catchall keys outside the known 103-key universe, so post-paste
   extra fields are never dropped; a pre-commit key guard ABORTS the transaction on
   any unknown key in stored blobs. NULL-valued keys are stripped by the builders
   (absent stays absent - the route's zod schemas reject explicit null for optional
   fields); jsonb canonicalizes key order on output, so the served payload is
   sha-256 BYTE-IDENTICAL pre/post migration (rehearsed). Backup tables are
   RLS-blocked with no grants (V49 precedent); anon/authenticated revoked incl.
   default privileges; service_role gets CRUD on the two live tables only.

3. JSON-STAYS POLICY (LAW): JSON remains BY DESIGN, with a per-kind justification,
   for: config maps (auditAssurance, featurePermissionOverrides), version
   counters/watermarks (blueprintHighWatermark, featureMatrixVersion, pmModelVersion,
   pmsOrderHighWatermark), ephemeral dedupe (mobileMutationIds), object-shaped
   bimElementLinks. EVERY other kind is scheduled for typed migration in later
   batches (census order: locations, people/RBAC, PM/scheduling, audits/QA,
   fjNotifications). Adding a new jsonb-truth kind requires changing this section
   first.

4. KEEP EVERYTHING: V134.1 rebase/merge semantics, V134 pure-mirror cache + DB-truth
   sync log, V133 visibility/attribution, V129/V130 rules, V126 wire, mobile V49 wire
   compatibility (zero client changes in the typing batch; wire byte-identical).

Rehearsal: R28 battery green offline; R29 typing 21/21 (byte-identical sha all kinds,
0 mismatches, idempotent 2x, 40001 rollback, revoke-repro, sparse OK, key guard,
typed-truth, passthrough, PostgREST wire == PG view); R30 regression on the
migrated replica: V133 36/36 + V134 20/20 + V134.1 15/15 + battery green.

Verification after deploy (Gregor's checklist, now mostly ONE command): sidebar
"Enterprise Edition . V135"; paste the V135 SQL; `node scripts/cafm-battery.mjs
battery` -> paste the report block + run the two sync_log queries it names. Manual
remains ONLY the phone UI tests and one Render-dashboard glance if a test fails.

### V135.1 hotfix note (Section 184): dual-casing alias pairs are supported wire synonyms

The live paste of `scripts/supabase-v135-wr-typed.sql` aborted at its own pre-commit
key guard: 227 PM work requests carry the camelCase keys `levelName` / `roomCode`
alongside `LevelName` / `RoomCode`. These are NOT junk: `PMTargetFields`
(smart-pm.ts) declares both casings and `BaseWorkRequestSchema` spreads them, so both
are legal wire keys on every WR; RoomRegistry deliberately writes both with equal
values, and readers treat each pair as synonyms with `??` fallback. V135.1 therefore:

- Key universe extended 103 -> 105 keys (`levelName`, `roomCode`); all array
  occurrences in the migration are byte-identical.
- Canonical storage: both casings share the typed columns `level_name` / `room_code`,
  PascalCase-first coalesce on write (cafm_wr_row) and on backfill; a row carrying
  only the camelCase key becomes visible to PascalCase-only readers (a fix).
- A new pre-commit CASING GUARD aborts the transaction if any row carries both
  casings of a pair with different values (message names table, pair, row count).
- The wire builders emit BOTH casings from the single coalesced column when not null
  (NULL-stripping rule unchanged), so every reader order sees the same value.
- The pre-commit key guard message now names every offending key with its row count
  (string_agg), so one error paste is enough to extend the migration next time.

Rehearsed offline (embedded PG + mini-PostgREST + real route): fixtures a-f PASS
(Pascal-only, camel-only, both-equal, both-different aborts, unknown-key aborts naming
the key, idempotent 2x, route save round-trip with camelCase + PascalCase precedence);
R29 21/21, R30 regression V133 36/36 + V134 20/20 + V134.1 15/15 + battery green.

## Section 185: concurrent-save black hole — mitigation + observability (V136, mobile V49 unchanged)

Evidence (live, two battery runs, Render logs): under truly concurrent same-site
pushes, 3 of 4 losing save RPCs never answered for the full 120 s AbortSignal
(`ms=123309` "Could not persist CAFM state" lines at 13:37:37Z / 13:40:04Z); run 2
showed the designed 409-rebase path working (D PASS) but E2 lost one edit with a
504. Single-threaded saves are healthy (~174-199 ms on the typed DB). No data
corruption ever: a hung request applies nothing.

ROOT CAUSE STATUS: NOT identified. NOT the Render router, NOT the V133 try-lock
(55P03 fails fast -> 503), NOT a gateway 504 (surfaces as 500). One Supabase/
PostgREST call per losing request simply never answers, only under truly
concurrent same-site pushes. V136 does NOT claim a fix — it bounds the blast
radius and instruments the location:

1. BATTERY RETRIES TRANSIENTS (scripts/cafm-battery.mjs): on 503/504 or a
   fetch-level network error the push waits ~2 s, re-reads the fresh base and
   retries (max 3 transient retries per push, in addition to the 6-attempt
   rebase loop). The report prints `transient retries (503/504/network): N` plus
   one rescued-push line each; the `same-base retries after a 409: 0` invariant is
   preserved (every retry re-reads first). D/E2 now measure convergence, not luck.
2. PHASE LOGGING (route.ts + lib/server/save-guard.ts): the failure line no longer
   hardcodes rpc="cafm_save_state_partial"; it carries phase (control-read |
   state-load | save-rpc) + phaseMs + total ms, so the next black hole names its
   location in one paste. Client-facing statuses/messages unchanged.
3. SAVE-RPC BUDGET (database.ts + partial-save.ts): CAFM_SAVE_RPC_TIMEOUT_MS,
   default 45000, clamped to [1000, CAFM_SUPABASE_TIMEOUT_MS]; ONLY the save RPCs
   (partial + legacy full-save fallback) get this AbortSignal; reads keep the
   general 120 s. DB statement_timeout is 30 s and healthy saves ~200 ms, so a
   black-holed save surfaces its clean retryable 504 in <=45 s, not 123 s. The
   V113 one-shot gateway-blip retry is unchanged and never double-applies
   (revision-checked RPC).
4. PER-SITE IN-PROCESS SAVE QUEUE (lib/server/save-guard.ts): a Map<string,
   Promise> chain serializes same-site saves inside the single Render instance
   (wait bound CAFM_SITE_SAVE_QUEUE_MS, default 60 s; on expiry the existing clean
   503 "Another save for this site is still running..." is returned; released in
   finally, also on error paths). Effect: the instance never issues two truly
   concurrent save RPCs for one site; the loser waits ~2 s, then 409s on the
   revision check and the client rebases — the D-pass path, guaranteed. The DB
   try-lock (55P03) STAYS the correctness authority for multi-instance futures;
   the in-process queue is an optimization + trigger removal, NOT correctness.
   The non-supabase file-lock path is unchanged.

Rehearsals (embedded PG + mini-PostgREST gateway with fault injection + real
route): R31 transient rescue (route-level 503 via double lock-busy, 504 via hung
RPC, network via dead port) — rescued on fresh base, edit lands exactly once,
same-base counter 0. R32 phase lines: save-rpc (phaseMs≈budget) and state-load
(phaseMs≈general budget) named; no hardcoded rpc string remains. R33 queue: two
concurrent pushes -> 200+409, rev +1, rebase lands (+2); 100 ms queue wait ->
clean 503 path; release-on-error verified. R34 regression: V133 36/36, V134 20/20,
V134.1 15/15, V135 typed-DB R29 21/21 unchanged. R35 end-to-end: full battery A-E
PASS with one black-holed save RPC rescued by transient retry; error line shows
phase save-rpc.

## Section 186: 409 rebase silent null (wedge replay livelock) — fixed (V137, mobile V49 unchanged)

Evidence (live wedge replay ~15:08Z on 02-ESOC): phone created an FJ (rev 272->273,
inline base64 photo), web pushed an edit to the same WR at base 273 -> 409 ->
"state conflict, retrying with jittered backoff" attempts 1-8 ALL at revision 273,
NO "rebased onto revision" line, NO loud FAILED line, then the stuck banner. The
wedged tab ran current V136 code - a genuine client defect, not a stale bundle.

Root cause chain (verified on disk): rebaseAfterConflict read a DELTA since the
client's stale revision; delta responses always carry state:null, so an incomplete
delta (deltaIsComplete false) or an unchanged envelope fell through to
raw = remote.state = null and the function returned null with NO log and NO throw;
applyConflictRebase returned silently on null (the V134.1 loud catch only fires on
thrown errors); revision.current never moved -> every retry re-pushed at the stale
base -> deterministic livelock until CONFLICT_RETRY_CAP=8 escalated to the banner.
The V126 poll already had the missing fallback (incomplete delta -> full GET); the
V133 rebase path was written without it.

Fix (V137):
1. rebaseAfterConflict NEVER returns null silently. When the first read yields no
   usable state (incomplete delta / unchanged envelope / missing base) it does a
   FULL GET (no knownRevision, no since) exactly like the V126 poll fallback, and
   logs "rebase delta read incomplete; falling back to full read" whenever the
   fallback fires. If even the full GET fails or yields no usable state it THROWS
   an error naming the base revision, the unchanged flag and delta completeness
   (cause attached), so the existing V134.1 catch logs the loud FAILED line.
   Every successful rebase still logs "rebased onto revision <n>"; every failed
   rebase now logs too.
2. 409 body visibility: StateRequestError carries the parsed response body
   (responseBody); ConflictBackoff.next(revision, error) includes serverRevision
   in the conflict log line when the 409 body has one (the pre-save 409 shape
   includes `revision`; the mid-save shape does not - both parse safely).
3. Nothing else moved: V132 jittered backoff + cap 8 + stuck-banner valve, V133
   rebase convergence, V134/V134.1 merge semantics, V126 wire, V129/V130 sync-log
   rules, V135/V136 server side untouched. No SQL. Mobile stays V49.

Rehearsals: R36 wedge repro (old bundle shows silent null + no log; new code logs
the fallback, prints "rebased onto revision N+1", returns the fresh revision),
R37 unchanged-envelope rebase via the real route (full GET fallback, alreadyOnServer
clears pending; old code silent null), R38 full-GET failure -> loud FAILED line,
revision stays put, R39 both 409 shapes parse, serverRevision in the log only when
present. R40 regression: V133 36/36, V134 20/20, V134.1 15/15, V135 R29 21/21,
V136 R31-R35 16/16, battery A-E green. No SQL changed; mobile untouched.

### V137.1 hotfix note (Section 186): fjNotifications composite-key merge + save-rejection surfacing

Live evidence: the wedge-replay edit was rejected by the DATABASE, not by a
conflict - 13x 23505 `fj_notifications_pkey` in the Postgres log, transaction rolled
back each time, revision pinned at 273, client conflict-looping on a mislabeled 409.
Root cause: `fj_notifications` PK = (site_id, wr_id, recipient) (supabase-v58; ids
were NOT unique in live data), but the whole merge pipeline keyed fjNotifications by
`id`: upsertRecordsById / buildPatchDelta baseById, and the web's local cleanup by
(wrId, recipient) never reached the DB (collectionRecords has no delete semantics).
DB row id A + push id B for the same (wrId, recipient) -> id-keyed append ->
delete+insert in the save RPC -> 23505 -> PostgREST 409 -> flattened to null ->
"State changed during save" -> loop.

Fixes (V137.1):
1. wr-patches.ts: per-kind identity map `COLLECTION_KEYS` (fjNotifications ->
   ["wrId","recipient"], all other record kinds keep ["id"]); new
   `upsertRecordsByKeys` (replace on key match, newest createdAt wins, ties ->
   payload order) used by BOTH server `applyDeltaPatches` and client
   `buildPatchDelta` changed-record detection. Same (wrId, recipient) with a
   different id now REPLACES (one row) instead of appending - no SQL repair needed.
2. database.ts: a 409 on a save RPC is the revision-conflict null ONLY when the body
   says so; any other save-RPC error carrying a PostgREST 4xxxx/5xxxx code throws
   with `{ status, body, saveRejected }` attached (any HTTP status - some gateways
   answer 500 for constraint violations). Non-save 409s (sync-log upsert etc.) keep
   the plain null rule. Route: a saveRejected error answers 409 with
   "Save rejected by the database: <SQLSTATE> <message>" + details, and logs
   `[cafm-save-rejected] site=... sqlstate=... constraint=...`.
3. Client (stuck-change.ts + cafm-store.tsx): `databaseRejectionReason` (409 with a
   DB error and NO revision field, both the PostgREST shape and the route's wrapped
   `{error: "Save rejected..."}` shape) and `staleSaveEscalation` (mid-save
   "State changed during save" 409 without revision persisting >= 2 attempts) are
   PERMANENT: the V54 orange banner shows the server's reason, no conflict loop, no
   rebase dance. The real conflict path (route 549, body carries revision) is
   unchanged: V137 convergence + jittered backoff + cap 8.

Rehearsals: R41 exact live repro (legacy row id A + push id fjn-X-R -> 200, one row,
WR edit lands), R42 same-id no spurious rewrite, R43 recipient sets one row each,
R44 forced 23505 -> 409 naming SQLSTATE+constraint in body/log, client classifies
permanent with zero conflict attempts, R45 real 549 conflict unchanged. R46 full
regression green (V133 36/36, V134 20/20, V134.1 15/15, V135 R29 21/21, V136
R31-R35 16/16, V137 R36-R39 9/9, battery A-E + clean). No SQL changed; mobile V49.

## Section 187: mobile V50 release and schema drift repair (V138, mobile V50)

Context (live, 08-12): after the V137.1 fj_notifications fix landed, the first-ever
dissatisfaction record reached the live state and the V49 phone wedged offline: every
sync answers HTTP 200 but the phone bundle rejects the CONTENT ("The portal returned
invalid synchronization data.", portal-sync.ts responseSchema.safeParse) on BOTH the
delta fast path and the full-sync fallback; 7 items queued offline (FJs 2026000934 /
2026000935 exist only on the phone). Nothing was lost; the server was fine.

MISSION 0 FINDING (evidence, offline repro against a copy of the live state served by
the real route): the rejecting schema is NOT SatisfactionSurveyRecordSchema - the full
dissatisfaction record (status "Answered", satisfactionStatus "Dissatisfied", ratingStars,
feedbackText/feedbackAt, followUpStatus "Needs_Follow_Up", notifiedRecipients,
followUpNotes) parses CLEANLY through the current SatisfactionSurveyRecordSchema. The
actual rejecting fields are in BaseWorkRequestSchema (packages/shared-schema/src/
work-requests.ts), which is STRICTER than the server's record truth (the state route
validates WR records with a catchall `workRequestRecord`):
- `CreatedBy: z.string().min(1)` (line 258) - phone-flushed FJs are stored with the typed
  `created_by` column NULL, so the assembled record has no CreatedBy -> rejected.
- `Activity[*].actorName / actorRole: z.string()` (lines 418-419) - Activity entries
  without actorName/actorRole -> rejected.
The phone validates EVERY synced WR with `z.custom(BaseWorkRequestSchema.safeParse)`
(portal-sync.ts), so ONE such record rejects the whole workRequests array and every
future sync dies. Reproduced offline: 9 of 787 live-shaped WRs rejected by the strict
schema (2026000001-0004, 2026000082-0083, 2026990001-0003), all on exactly those two
fields; the strict schema is IDENTICAL between the V49-release commit (0f6907f, V133 -
the last commit where MOBILE_APP_VERSION was bumped) and HEAD, so the drift is on the
DATA side (server write path V134-V137.1 stores looser truth), not the schema source.

FIX (mobile only; shared-schema and web semantics untouched):
- NEW apps/mobile-app/src/lib/live-work-request.ts: `normalizeLiveWorkRequest` fills only
  the drifted fields (CreatedBy -> "unknown", Activity actorName/actorRole -> "") and
  runs the FULL strict BaseWorkRequestSchema on the normalized copy;
  `liveWorkRequestSchema` = z.custom over that; `firstWorkRequestIssue` +
  `syncParseError` name the first offending WR + zod path in the console when a response
  is still rejected, so future drift is diagnosable on the phone.
- portal-sync.ts: `workRequestSchema = liveWorkRequestSchema` (line count held at the
  600 cap by collapsing two comment lines); the parse-failure branch now throws
  `syncParseError(data, parsed)`. IndexedDB database name, object stores and queued-item
  format are UNCHANGED - the 7 queued items survive the app update and flush afterwards.
- Drift size honestly: ZERO compile errors (`npx tsc --noEmit` in apps/mobile-app shows
  only the pre-existing TableColumns TS2307; apps/mobile-app and packages/shared-schema
  sources are byte-identical to the V49-release commit) - the entire drift is the
  runtime schema-strictness mismatch above. `npm run build` (vite) green.

RELEASE: MOBILE_APP_VERSION 'V49' -> 'V50' (apps/mobile-app/src/version.ts, LF),
service-worker cache `cafm-mobile-v49:` -> `cafm-mobile-v50:` (public/sw.js, LF),
PLATFORM_VERSION -> "V138". build-cloud re-exports the V50 bundle to
apps/web-portal/public/mobile (sw cache cafm-mobile-v50 confirmed in the built output).

REHEARSALS (embedded PG 55994 db v1351 + mini-PostgREST gateway 4100 + real dev route
3000, live-shaped state incl. full dissatisfaction records):
- R47: OLD strict schema FAILS the live-shaped full state (9 WRs rejected - reproduces
  the exact "invalid synchronization data" wedge); NEW mobile responseSchema PASSES the
  same full state (787/787 WRs), the delta envelope, and the dissatisfaction-carrying WR.
- R48 queue persistence/flush: pre-upgrade 7-item queue (2 phone-only FJs + step +
  session + assignment + photo) flushed through the NEW bundle: synced=7 failed=0, both
  FJs landed server-side with content, step/session/photo/assignment merged, all 7
  mutation ids recorded, queue marked SYNCED in (fake) IndexedDB zero loss; re-flush
  dedupes (no server write, revision unchanged).
- R49 wedge replay on the NEW build: phone FJ push green -> web dissatisfaction edit via
  the real route (rev bump) -> phone re-sync GREEN (no parse rejection), phone renders
  the FJ WITH the dissatisfaction record; newest full state still parses.
- R50: old schema still rejects the live truth (the wedge cause), new schema accepts
  every WR; web regression suites re-run green (V133 36/36, V134 20/20, V134.1 15/15);
  mobile vitest identical to HEAD (76 passed / 32 pre-existing env failures, unchanged
  by this fix). V138 rehearsal total: 21/21 PASS.

Verification: check-code-health PASS, web-portal `npm run typecheck` PASS, mobile
`npx tsc --noEmit` PASS (pre-existing TS2307 only), mobile `npm run build` PASS,
`node scripts/build-cloud.cjs` PASS. CRLF intact (version.ts/sw.js stay LF by
convention). No SQL touched, NEVER pushed.

## Section 188: FJ satisfaction survey trigger at 90 + PM follow-up exclusion + survey visibility (V139, mobile V50 unchanged)

Business rules (Gregor, 08-12, confirmed): the requestor survey is sent when the team
leader approves the FJ to 90% (NOT at 78%); an FJ opened as a follow-up of a PM NEVER gets
a survey (the team leader owns those; no external requestor). FJ = small work < 750 EUR.

MISSION 0 FINDING (diagnostic, live-state copy via embedded PG + real route; nothing
modified): the live "Answered" dissatisfaction test record is NOT on 2026000933.
2026000933 does not exist in the state copy at all (it is the phone-created FJ shown at
50% in Gregor's screenshots, follow-up of PM 2026000008, no survey). The record with the
V137.1-verification test answer (feedbackText "Test123") is on **FJ 2026000086**, WR_Type
FJ, **Percentage 100, status Closed**, NOT a PM follow-up (no parent/origin fields):
token 2026000086-9457hupw, sentAt 2026-11-20T13:28:25.065Z, status "Answered",
satisfactionStatus "Dissatisfied", ratingStars 1, feedbackText "Test123",
feedbackAt 2026-11-22T20:41:44.453Z, followUpStatus "Needs_Follow_Up", notifiedRecipients
[yvonne.becker, mark.meyer, claudia.fischer @esa.example]. Separately, 197 seed FJs at 78%
carry Answered dissatisfaction records (token fj-esoc-door-done-seed) - the 78%-era
surveys the old trigger created; all left untouched. The only 50%-with-survey record in
the copy was a V138 rehearsal artifact, not live data.

CHANGES (web-only; no mobile file, no SQL, no schema change):
- lib/fj-satisfaction.ts: NEW `fjSurveyDue(wr)` = FJ AND Percentage in [90,100] AND status
  !== "Cancelled". `isCompletedFj` deliberately KEEPS its 78% threshold (display
  predicate only; its single caller, the popup rating button, was re-gated). NEW
  `collectPmFollowUpFjIds(workRequests)` - one pass collecting every PM's FollowUpFJIds
  plus FJ-side parent links that resolve to a PM (same rule as getParentPM in
  wr-signals.ts). `ensureFjSurveys` now creates surveys only for FJs that are
  fjSurveyDue AND not in the follow-up set AND have no Satisfaction yet; idempotent,
  never touches existing records.
- components/modules/FJWorkRequestPopup.tsx: the "Simulate / Open Requestor Rating
  Email" button gate is now `fjSurveyDue(workRequest) && !parentPM` (was isCompletedFj);
  renders the new <SatisfactionSection> in the "Work request details" tab.
- components/modules/FJSatisfactionPanels.tsx: NEW `SatisfactionSection` - compact
  satisfaction block shown WHENEVER wr.Satisfaction exists, regardless of percentage
  (status, sent date, sent-to, and when Answered: stars + verdict + feedback comment/date
  + follow-up status). Satisfied answers are now visible too. DissatisfactionPanel keeps
  its follow-up/reopen controls but no longer repeats the rating/feedback rows (rendered
  exactly once, in SatisfactionSection).
- app/rate-fj/[wrId]/page.tsx: hardened - submission accepted ONLY when the WR has a
  survey AND the URL carries its exact token; missing token (previously passed), wrong
  token, and no-survey WRs are all rejected; an already-Answered survey still shows the
  thank-you page (second submission blocked). Legitimate link flow unchanged
  (FJSatisfactionPanels RatingEmailModal always appends ?token=).

REHEARSALS (embedded PG 55994 + mini-PostgREST gateway 4100 + real dev route 3000;
25/25 PASS): R51 old code creates a survey at 78% (bug reproduced), new code: nothing at
78/89%, exactly one Sent_Pending survey with token and sentToEmail=requestor at 90% and
100%; R52 PM follow-up FJs (both FollowUpFJIds-listed and FJ-side-linked) get NO survey at
78/90/100% while a normal 100% FJ does, and getParentPM resolves both directions;
R53 rendered rate-fj page: correct token -> form; token removed -> rejected; wrong token
-> rejected; no-survey WR -> rejected; legitimate dissatisfied submit -> Answered +
fjNotifications with V137.1 composite-key ids fjn-<wrId>-<recipient>; second submission
blocked; R54 fixtures + live-shaped full state: every pre-existing Satisfaction record
byte-identical after repeated ensureFjSurveys incl. save/load round-trips, no deletions,
idempotent, new surveys only on due non-follow-up FJs (live state: 0 changes); R56
SatisfactionSection renders at 50% for both Dissatisfied and Satisfied answers, empty
when no survey; red panel intact and no duplicated comment.

REGRESSION (R55): V133 36/36, V134 20/20, V134.1 15/15, cafm-battery A-E PASS (+clean),
V139 rehearsal 25/25. (Two suite hiccups during the run were rehearsal-DB pollution from
the battery's own records - re-seeding fj_notifications and re-running restored green;
the route does not import fj-satisfaction, confirmed by grep.) Mobile untouched:
`git diff --stat` names only web-portal files, so mobile vitest output is definitionally
unchanged.

Verification: check-code-health PASS, web `npm run typecheck` PASS, `node
scripts/build-cloud.cjs` PASS, PLATFORM_VERSION "V139", CRLF intact on every touched
file. No SQL, NEVER pushed.

## Section 189: FJ 90% approval step + team-leader survey prompt + mobile create UX + unified WR ID allocation (V140, mobile V51)

MISSION 0 FINDING (vanishing mobile FJ, evidence only, nothing modified): in the
live-state copy, Gregor's test FJs 2026000936/937/938 are fully ABSENT from BOTH
work_requests and deleted_work_requests - so they were not explicitly deleted (an
explicit delete always tombstones into deletedWorkRequests, WRDataGrid.remove; the
sync_log shows deletions only from test scripts) but removed by a collection-replacing
client write (a full save whose payload lacked the FJ) roughly one poll cycle (~5 s)
after the phone push landed - matching "appears within seconds, gone ~5 s later, phone
still shows it" (the phone's merge never deletes non-other-site WRs). Enabler proven on
disk and empirically: the phone allocated with shared-schema's naive FIRST-FIT over
live IDs only, landing on low gap IDs which on live are the deleted/seed-reserved ones
(95/98/101/104/107... + tombstones); the web's scopeData strips Snowdon seed-signature
WR IDs (2026990001-2026990005) from live workRequests on EVERY load (verified: scopeData
keeps a normal gap ID, drops 2026990001/2026990004), and the web allocator never issues
deleted IDs (wr-id-migration: watermark + deleted exclusion + localStorage watermark).
FIX (unified allocation): shared-schema allocateWorkRequestId now takes
{ deleted } and allocates ABOVE the high-watermark of live+deleted IDs (normal range
capped at 989999 like the web; synthetic >= 990000 ids stay reserved) - never a low
gap. The phone holds the synced deletedWorkRequests in MEMORY only
(apps/mobile-app/src/lib/deleted-wr-ids.ts - IndexedDB name/stores/queue format
unchanged), re-read on every full sync AND delta read (portal-sync.ts), and all three
App.tsx allocation sites pass { deleted: getSyncedDeletedWrIds() }.

MISSION 1 (90% step, web): WR_Statuses gained "Team Leader Approved"/"Approved" at 90%
for both ESA work types (additive; WorkRequestStatus is a free string, no schema
break). wr-transition-rules: new canApproveWorkRequestAt90 (=== 78); canCloseWorkRequestAt100 now requires === 90 with updated error/tooltip texts. FJ popup: transition
list is now Cancel 27 / On Hold 55 / Technically Completed 78 / Team Leader Approved 90 /
Complete 100; the 90 button requires canCloseWR100 (the same supervising role set:
TeamLeader, QAInspector, TechnicalOfficer, SiteAdministrator, SuperAdmin). The
isWrTerminal trap is fixed: isWrTerminal (>= 78) is unchanged and still drives the
labor-history/field read-only intent, but the popup's transition buttons now gate on
transitionsLocked = [27, 29, 100] only, so 90%/100% stay clickable at 78/90.
WorkRequestCards: PM "passed" bucket shows "Team Leader Approved (90%)" at 78 and
"Complete (100%)" at 90. V139 survey logic unchanged: fjSurveyDue (>= 90) now fires
naturally on the 78 -> 90 move for normal FJs.

MISSION 2 (team-leader survey prompt): on a 78 -> 90 approval of a PM follow-up FJ (or
any FJ with no RequestorEmail), the popup opens SurveyPromptModal (FJSatisfactionPanels)
with three paths - No survey (also the default on close; never blocks) / pick a person
from the site's userAccessProfiles directory / type an email. Choosing creates a normal
Sent_Pending survey with that sentToEmail via the new idempotent createSurveyForRequest
(fj-satisfaction.ts); rateable through rate-fj with its token (V139 hardening intact).
PM follow-ups still never get an automatic survey at any percentage.

MISSION 3 (mobile V51 create UX): handleCreateMobileFJ now shows "Fast Job <WR_ID>
created" (toast) and opens the new FJ (setSelectedWR + hub view); the create form
(EquipmentInspectionView) has a Trade selector sourced from CLASSICAL_TRADES, saved as
TradeId/TradeName on the record (follow-up creation still inherits the parent trade);
creation uses the unified allocation. IndexedDB schema and queue format unchanged.
MOBILE_APP_VERSION V51, sw cache cafm-mobile-v51 (both LF), PLATFORM_VERSION V140.

REHEARSALS (embedded PG 55994 + gateway 4100 + real route 3000): R62-R66 20/20 PASS -
old code had no 90% step (canClose at 78, no 90 in old WR_Statuses); new WR_Statuses has
90 for both work types; nothing at 78, exactly one Sent_Pending survey at the 78->90
move; prompt paths (person/typed email/No) all correct and idempotent; 100% gated to 90
with the new tooltip; unified allocation above the watermark and never in the deleted
list while OLD first-fit reissues a tombstoned gap; end-to-end R66: phone flush with the
unified id, then 5 real web poll/scopeData/save cycles + phone re-sync - FJ survives,
zero loss.

REGRESSION (R67): V133 36/36, V134 20/20, V134.1 15/15, V135 R29 21/21, cafm-battery A-E
PASS + clean. Mobile vitest: failing-test set byte-identical to HEAD (37 FAIL lines, all
pre-existing env failures: export-excel resolution, schema mocks, jsdom); no new
failure introduced (count reads 33 vs 32 on a flaky env-counted case, identical set).

Verification: check-code-health PASS, web typecheck PASS, mobile tsc PASS (pre-existing
TableColumns TS2307 only), shared-schema build+tsc PASS, mobile vite build PASS,
build-cloud PASS (built public/mobile carries V51 + cafm-mobile-v51), CRLF intact
everywhere (version.ts/sw.js LF by convention). No SQL, NEVER pushed.

## Section 190: FJ status button direction coloring + survey prompt placement (V141, mobile V51 unchanged)

MISSION 1 (direction coloring, FJ popup): the transition row (Cancel 27 / On Hold 55 /
Technically Completed 78 / Team Leader Approved 90 / Complete 100) moved into a new
component apps/web-portal/components/modules/FJStatusTransitions.tsx and is grouped by
workRequest.Percentage into three directions with a data-direction attribute:
BEHIND (percent < current, plus Cancel 27 / On Hold 55 at any non-current percentage -
backward-neutral) = amber outline `border-amber-400 bg-amber-100 text-amber-900` and a
tooltip suffix "Moves this Fast Job back to X%." (or "Backward action (cancel / hold).");
CURRENT (===) = `bg-blue-600 ring-2 ring-blue-300 ring-offset-1` + " ●" suffix and
tooltip "Current status (X%)."; AHEAD (>) = unchanged forward look `bg-slate-700`.
All V140 disabled/permission/tooltip rules are byte-identical (transitionsLocked
[27,29,100], 78 needs canCompleteWR78, 90 needs canCloseWR100 + exactly-78 via
canApproveWorkRequestAt90, 100 needs canCloseWR100 + exactly-90 via
canCloseWorkRequestAt100); only the visual grouping and tooltip suffixes were added.
The WR cards' 90-at-78 / 100-at-90 buttons stay forward-only (unchanged) - they are
already direction-unambiguous.

MISSION 2 (prompt placement): SurveyPromptModal moved from the "Work request details"
tab block to the popup ROOT (FJWorkRequestPopup, right after <FieldUpdateBadges />), so
the 78 -> 90 approval on the "Labor, parts & Completion" tab opens the prompt
immediately, regardless of the active tab. The V140 trigger rule is unchanged:
percentage === 90 && (parentPM || !workRequest.RequestorEmail) -> surveyPromptOpen.
Card path decision (documented per brief): the WorkRequestCards 90 button only exists
for requestType === "PM" records; PMs are not Fast Jobs and fjSurveyDue is FJ-only, so
no survey prompt is needed or possible there - no card change, nothing left silent.
createSurveyForRequest / ensureFjSurveys / rate-fj / SatisfactionSection / V139-V140
survey rules untouched.

MISSION 3: everything else untouched. Web-only change; mobile stays V51 (no mobile file
changed); no SQL; PLATFORM_VERSION V141.

REHEARSALS (embedded PG 55994 + gateway 4100 + real dev route 3000): R68/R69 15/15 PASS -
rendered popup at 50 shows 27/55 behind (amber) + 78/90/100 ahead (slate) with nothing
current; at 78 the 78 button is current (blue + ring + ●), 27/55/78 behind-or-current,
90/100 ahead; disabled/permission/tooltip rules unchanged; 78->90 approval of a PM
follow-up FJ performed ON the "Labor, parts & Completion" tab opens SurveyPromptModal
immediately (person pick creates a Sent_Pending survey with token; typed email and No
work; close = No); a normal FJ with requestor gets no prompt.
R70 regression: V133 36/36, V134 20/20, V134.1 15/15, V135 R29 21/21, V139 25/25,
V140 20/20, cafm-battery A-E PASS + clean. (R16's first re-run FAIL was rehearsal-DB
pollution, not a code regression: the constant marker "R16-failed-save" from an old
run persisted in work_requests' wide `activity` column and was re-served by whole-row
ok-saves; an isolated probe proved the hung save 504s and never lands - after cleaning
the marker from both jsonb columns the suite is 20/20.)

Verification: check-code-health PASS, web typecheck PASS, build-cloud PASS, CRLF intact
on all touched files, git diff touches only web files + docs. No SQL, NEVER pushed.

## Section 191: Overview tables date range filters (V142, mobile V51 unchanged)

SCOPE (locked decision): the three pure date columns of the one shared overview grid
(WRDataGrid - PM/FJ/LJ all render through it, so one fix lands in all three) get a
from/to date-range filter: "due" (DueDate), "margin" (MarginDate), "created"
(CreatedDate). The "sla" column (SLA Target) is a datetime embedded in a label string
and stays text-filtered only.

MISSION 1 - new component apps/web-portal/components/common/DateRangeFilter.tsx (189
lines, plain React + Tailwind, no date library; DateInputDDMMYYYY/DateTimeInputDDMMYYYY
untouched). Exports DateRangeFilter (header-cell calendar icon + popup) and
DateRangeFilterSummary (filter-row cell). UX exactly as specified: icon button next to
the sort button, filled bg-blue-600 while a filter is active; popup = month grid (month
name, < > navigation, weekday initials, day cells, from/to highlighted plus days
between) + From/To DD-MM-YYYY text fields + Clear. FIRST day click = From and applies
immediately while the popup stays open; SECOND day click = To (swapped if earlier than
From) and the popup closes; click outside with only From chosen = single-date filter
(that calendar day only) and closes; Esc closes keeping the current filter; invalid
text shows the house red hint "Enter a valid date as DD-MM-YYYY." and never corrupts the
table; Clear removes both dates. Text fields commit on Enter/blur (From only =
single-date; From+To = range, normalized if swapped).

MISSION 2 - WRDataGrid integration (194 -> 221 lines, under the 240 target): new state
dateFilters: Partial<Record<"due"|"margin"|"created", { from: string; to: string }>>
(ISO YYYY-MM-DD, "" = unset; from-only = that one day). Semantics: inclusive on both
ends, date-only comparison on the calendar-day part of the ISO value (datetime values
match by their calendar day); rows with an empty cell in that column are hidden while
its date filter is active - same as the substring filter. Combines by AND with text
filters, disputeMode, LJ grouping, sort, column visibility/resize. onFilterCount counts
one active date filter as 1. The V79 Excel export uses `displayed`, so it inherits the
range automatically. The filter-row cell for due/margin/created shows the compact
summary ("03-12-2026" or "01-12-2026 → 07-12-2026") with a small ✕ to clear, instead of
the generic text input; all other columns keep their text inputs.

REHEARSALS (real WRDataGrid + DateRangeFilter mounted in jsdom, export stubbed):
R71/R72 24/24 PASS - first click refilters live with popup open + icon active, second
click closes with the inclusive range, swapped clicks normalize, outside click = single
day, text From/To + Enter, invalid text hint without corrupting, Esc keeps filter, Clear
and filter-row ✕ remove it, onFilterCount 1 per date filter, empty-date rows hidden,
datetime values match by calendar day, all three columns independently, month navigation,
date AND text filter combine, Excel export receives exactly the filtered rows.
R73 regression: V133 36/36, V134 20/20, V134.1 15/15, V135 R29 21/21, cafm-battery A-E
PASS + clean. Mobile untouched (git diff apps/mobile-app empty; vitest not re-run - no
mobile file changed).

Verification: check-code-health PASS, web typecheck PASS, build-cloud PASS, CRLF intact
on all touched files, PLATFORM_VERSION V142, MOBILE_APP_VERSION still V51. No SQL, NEVER
pushed.

## Section 192: BIM model storage durability + uploaded-model detection + copy cleanup (V143, mobile V51 unchanged)

MISSION 1 (durable storage): uploads now persist to the PUBLIC Supabase Storage bucket
"bim-models" at <siteId>/<buildingId>.ifc.gz via the V86 Storage API pattern
(GET /storage/v1/bucket first, else POST create, "already exists|duplicate" tolerated,
401/403 -> clear SUPABASE_SERVICE_ROLE_KEY hint that now surfaces in the POST response).
The seam lives in lib/server/object-storage.ts: resolveBimModelStorage(limit) returns a
SupabaseStorageAdapter for bucket bim-models (200 MB limit) or null when no Supabase
backend is configured - no local fallback, because the old .data/bim instance disk was
the durability bug (wiped on every Render deploy). The ObjectStorage interface gained
list(prefix); cad-plans/files callers are unchanged. The .data/bim path remains ONLY as
the lazy-migration reader: on first list sight of a legacy file it is uploaded to the
bucket and the local copy is deliberately left in place. app/api/bim-models/route.ts
(297 -> 402 lines, under the 600 cap): the list merges bundled public/bim + bucket
objects + migrated legacy files and every entry carries a `url` (/bim/<file> for bundled,
bucket public URL for uploads); single-model GET keeps the gzip ISIZE footer read, bucket
objects report the storage-provided size; download/PATCH serve and write through the
bucket (replace = delete + put per building; no DELETE endpoint); 200 MB cap, client
gzip, plain-beats-gz, SITE-0x normalization all unchanged. POST without a configured
backend answers 503 and never touches instance disk.

MISSION 2 (RoomRegistry integrity): the building coverage probe now reads the
/api/bim-models catalogue (bundled + uploaded) instead of HEAD /bim/<bl>.ifc.gz, and the
per-room "Check rooms against model" fetches the model content from the list entry's url
(bucket public URL for uploads, /bim/ for bundled) and unpacks it with the unchanged
V101 DecompressionStream path (plain .ifc entries are read as text). The caveat
"runtime-uploaded models are not detected" and its tooltip twin are removed; wizard
wording now says "A BIM model covers its building." etc. BimModelInfo gained optional
`url`. RoomRegistry 490 -> 498 lines (under the 550 module cap).

MISSION 3 (copy, strings only): ConditionMap drops the false "The current BIM viewer
does not render IFC models." and says honestly that pins show the asset's room, polygons
are the stored floor geometry, and sample/imported geometry is not a surveyed floor
plan. FloorPlanViewer: "This is sample geometry, not a surveyed floor plan."
GroundStationsWorkspace: "(demo scope)" and the "promoting a station ... next step"
roadmap sentence removed; the read-only statement and the public ESA ESTRACK description
kept. Grep gate: zero occurrences of "does not render IFC" / "demo scope" /
"demonstration geometry" / "read-only for the demo" in components.

REHEARSALS (embedded PG + storage-emulating gateway + real dev route 3000, rendered
jsdom where stated): R74 16/16 PASS - bucket auto-created once (already-exists tolerated),
upload lands as bucket object, list shows source=uploaded with bucket url, download
serves raw IFC with X-BIM-Source: uploaded, after deleting .data/bim the model is still
listed and downloadable, a planted legacy disk file is migrated on first list (local
copy kept), bundled entries unchanged with ISIZE footer, single-model GET keeps the
footer, bucket-create 403 surfaces the SUPABASE_SERVICE_ROLE_KEY hint. R75/R76 11/11
PASS - rendered RoomRegistry: caveat gone, "No BIM model" tab counts only the
model-less building, uploaded model counts as coverage, scan fetches the bucket public
URL, R-TEST marked "exists in the model" and R-OTHER "does NOT exist in the model",
bundled S01-BL-1 still covered; ConditionMap renders the new wording. R76 regression:
V133 36/36, V134 20/20, V134.1 15/15, V135 R29 21/21, cafm-battery 7/7 PASS + clean;
mobile diff empty (vitest untouched).

Verification: check-code-health PASS, web typecheck PASS, build-cloud PASS, CRLF intact
on all touched files, PLATFORM_VERSION V143, MOBILE_APP_VERSION still V51, .data/ stays
gitignored. No SQL, NEVER pushed.

## Section 193: Maintenance Coordination Hub - impact class 0-4, shared outage calendar, Mission Control conflict warnings (V144, mobile V51 unchanged)

DECISIONS (Gregor, locked): scope = impact class + outage calendar + conflict warnings +
hub surface; standalone coordination activities without PM/WR are a later round. The hub
is a NEW TOP-LEVEL SIDEBAR PAGE "Coordination Hub" (/coordination-hub, icon CalendarCheck,
Operations section, badge = useCoordinationActionCount(90)), registered in
person-modules as key "coordinationHub". Impact class is MANUAL, default 0, and NEVER
gates - evaluatePmGate is untouched (verified byte-identical output at classes 0-4).

MISSION 1 (impact class): shared-schema pm-coordination.ts - PmCoordinationRecordSchema
gained `impactClass: z.number().int().min(0).max(4).default(0)` (old records parse clean
with 0) plus exported IMPACT_CLASS_LABELS (0 "No significant impact", 1 "Reduced
redundancy", 2 "No redundancy during maintenance", 3 "Service unavailable", 4 "High
impact - critical central service") and IMPACT_CLASS_PILL (slate/amber/orange/rose/red).
PmCoordinationWorkspace has a compact 0-4 selector writing through the existing
upsertRecord + appendLog path. Hub list and calendar chips show the pill; the hub list
gains an impact-class filter. DISCUSSION_OUTCOMES gained "Mission_Conflict_Acknowledged"
(new tag, documented here; no existing tag fit).

MISSION 2 (hub page): app/coordination-hub/page.tsx -> components/modules/coordination/
CoordinationHub.tsx (52 lines) with a LIST/CALENDAR toggle. LIST imports the existing
PmAlignmentHub unchanged as the single source of truth (the Work Requests PM tab keeps
working as today; no forked copy). CALENDAR renders OutageCalendar. Both open the same
PmCoordinationWorkspace drawer. Site context via useSiteContext like other top-level pages.

MISSION 3 (outage calendar): components/modules/coordination/OutageCalendar.tsx (152
lines) - month grid (prev/next/Today), Monday-first, date-only comparisons on
targetDate. Each day cell lists that day's items as compact chips (trade, building,
impact pill, gate pill; left border colored by impact class; click opens the workspace).
Mission events render as labeled colored bands across their spanned days (band color by
criticality: Critical red, High orange, Standard blue). Filters: text search
(equipment/PMS/WR), building, trade, impact class, team relevance, gate status - each
alone and combined.

MISSION 4 (conflict detection + documented resolution): NEW pure
detectMissionConflicts(items, missionEvents) in shared-schema mission-control.ts - a
conflict = item targetDate inside the event's calendar-day window AND item building in
event.buildingIds; returns per item [{ missionRef, missionName, eventType, criticality,
constraint }]. missionConstraintSeverity: TOTAL_LOCKDOWN = error/red "no maintenance
during this ops window", COORDINATE_FIRST = warning/amber "mission lead must be consulted
first", PLANNED_ONLY = info/blue "only planned work allowed". Hub list: "Conflicts"
filter + red count badge in the header + per-row conflict chips (green ✓ when resolved).
PmCoordinationWorkspace: conflicts panel per item with an Acknowledge/resolve action
writing the NEW optional record field `missionResolutions` (record keyed by missionRef:
{ resolvedBy, note, resolvedAt }) via upsertRecord + appendLog(outcomeTag
"Mission_Conflict_Acknowledged"); resolved items show the resolution note instead of the
raw warning; history stays in the discussion log. NO automatic blocking anywhere -
warnings + recorded resolutions only. CoordinationItem helpers impactClassOf/buildingIdOf
in lib/pm-coordination.ts.

MISSION 5 (unchanged semantics): evaluatePmGate, gate transitions, team/requirement
statuses, discussion outcomes, decisionOverride, postpone->freeze, newsflash, V132-V140
sync/survey/allocation rules all unchanged. pmCoordination stays lazy; new fields are
optional/default so existing records never break. MOBILE FINDING: mobile validates
pmCoordination STRICTLY but via the SHARED schema (apps/mobile-app/src/App.tsx:63 and
lib/portal-sync.ts:43 both use PmCoordinationRecordSchema from @cafm/shared-schema), so
extending the shared schema covers mobile - no mobile source change, no V51 rebuild
needed; mobile only reads coordination records into siteContext, it never writes them,
so the pre-rebuild bundle cannot drop the new fields. Line caps hold (route 664/665,
cafm-store 684/685, portal-sync 594/600; MainLayout 297->301 within its +60 legacy
allowance). CRLF everywhere. No SQL.

REHEARSALS (embedded PG 55994 + storage gateway 4100 + real dev route 3000 + jsdom):
R77-R79 23/23 PASS - old record defaults to 0, gate byte-identical at all classes,
selector persists impactClass 4 + log entry, hub impact filter, calendar grid/chips/
mission band spanning 3 days/month nav/all filters/chip-click drawer, all three
constraint severities, no false positives (wrong building / outside window), conflict
badge + filter, acknowledge writes missionResolutions + Mission_Conflict_Acknowledged
log, JSON round-trip safe. R79b: resolution + impactClass survive a REAL save + reload
cycle through /api/cafm-state (POST delta -> GET). R80 regression: V133 36/36, V134
20/20, V134.1 15/15, R29 21/21, cafm-battery 7/7 PASS + clean; mobile diff empty.

Verification: check-code-health PASS, web typecheck PASS, shared-schema build PASS,
build-cloud PASS, CRLF intact on all touched files, PLATFORM_VERSION V144,
MOBILE_APP_VERSION still V51. No SQL, NEVER pushed.

## Section 194: Door label tool - per-building label colors, QR code, single + bulk PDF export (V145, mobile V51 unchanged)

DECISIONS (Gregor, locked): building colors are EDITABLE per building in the Locations
admin (no fixed palette, no external color standard); the scannable code is a QR code of
the room code only; both SINGLE (one room) and BULK (whole floor / whole building, one
label per page) exports; NO new state collection - the color lives on the existing
building record; NO SQL.

MISSION 1 (per-building label color): shared-schema locations.ts BuildingSchema gained
`labelColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional()` - optional, so every legacy
record without it parses clean. Locations admin: the LocationEditor building form has a
native color picker + hex text field + "Clear (default)"; validateLocationForm rejects
non-#RRGGBB junk (padding is trimmed); LocationsWorkbench.applyEditor persists the
trimmed hex through the existing building upsert with UpdatedAt, clearing removes the
field. The buildings table gained a swatch column (stored color, else "default").
FALLBACK: unset or cleared = #0066CC (ESA blue, the example label's band color) - every
legacy building stays printable with zero admin work.

MISSION 2 (the label PDF): NEW apps/web-portal/lib/door-labels.ts (258 lines, pure and
testable; the PDF doc factory and the QR provider are injectable for rehearsals). A4
portrait, ONE label per page, top-down: 1) header band full width, 28mm, filled with the
building's labelColor (fallback #0066CC) + white lowercase "esa" wordmark 26pt bold
(LABEL_WORDMARK constant - documented placeholder; public/ has no logo asset yet, an
official logo PNG drops in there later without redesign); 2) room code 60pt bold, the
biggest element; 3) location line "building name - level - Site <id>" 11pt gray;
4) occupants block: cifmPeople matched on ALL THREE stationed fields (stationedSiteId +
stationedBuildingId + stationedRoomId), sorted by displayName, one line per person -
bold 13pt name, then gray 10pt "departmentTeam - employeeCode"; empty rooms still print
(header, code, location, QR) with NO placeholder text; 5) QR code of the room code only,
26mm, bottom-right (qrcode.react QRCodeCanvas rendered into an offscreen canvas -> PNG
data URL -> doc.addImage; house patterns PhoneShare.tsx + AssuranceReports.tsx);
6) footer "Generated by CAFM Enterprise - <PLATFORM_VERSION> - <DD-MM-YYYY>".
Filenames: DoorLabel-<roomcode>.pdf (single), DoorLabels-<building>-<floor>.pdf and
DoorLabels-<building>.pdf (bulk).

MISSION 3 (triggers in the Room Registry): per-row "Door label" button -> single-room
PDF, instant and client-side (state already in the store, no server round-trip); registry
header bulk control = building select + scope select (This building / This floor) + floor
select + "Door labels PDF" button -> one PDF, one label per page, rooms ordered by floor
(Basement first, then ascending FloorNumber with LevelName fallback) then RoomCode
(roomsForLabelScope / orderRoomsForLabels). Same generator on both paths.

MISSION 4 (semantics that must not change): V132-V144 sync / typed-DB / survey /
coordination / BIM rules unchanged; line caps hold (route 664/665, cafm-store 684/685,
portal-sync 594/600; RoomRegistry 546 lines under the 550 module cap). No new dependencies
(jspdf ^2.5.1 and qrcode.react ^4.2.0 already in apps/web-portal/package.json). CRLF
everywhere. No SQL. MOBILE FINDING: mobile parses buildings through the SHARED schema
with strip-not-reject semantics (apps/mobile-app/src/lib/portal-sync.ts:28 wraps
BuildingSchema.safeParse in z.custom; zod z.object default strips unknown keys).
Verified against the built dist: the old V51 bundle schema strips labelColor and still
parses (success, key removed); the new schema parses legacy records clean, keeps a valid
labelColor and rejects junk. Mobile therefore stays V51 with zero mobile file changes -
mobile only reads buildings, and door labels are a web-portal feature, so nothing written
back from mobile can drop the field.

REHEARSALS (embedded PG 55994 + storage gateway 4100 + real dev route 3000 + esbuild
bundle of the real lib/door-labels.ts, lib/locations.ts and LocationEditor.formValuesFor):
R81 single label + R82 bulk = 31/31 PASS - band fill from the building labelColor,
fallback (0,102,204) when unset, white bold wordmark, 60pt room code, location line, QR
payload equals the room code exactly, 26mm bottom-right PNG, occupants matched on all
three stationed fields and sorted, bold name + gray dept/code, empty room prints with no
placeholder, exact filenames, one page per label, ordering Basement(-1) -> Level 0 ->
Level 2 -> Level 10 then RoomCode, floor scope vs building scope. R83 color admin 25/25
PASS: validateLocationForm accepts #aabbcc / #FF8800 / whitespace-padded hex, rejects
red / #12345 / #1234567 / 123456 / #GGGGGG / #AA22FFx / ##AA22FF, empty OK, floor forms
ignore the field; formValuesFor prefills the stored color; REAL save + reload cycle
through /api/cafm-state: set #AA22FF persists, clear removes it, other buildings keep no
labelColor, cleanup restores the original record byte-identical. R84 regression: V133
36/36, V134 20/20, V134.1 15/15, R29 21/21, R77-R79 spot set 23/23, cafm-battery A-E all
PASS + clean, mobile vitest unchanged (33 failed / 75 passed - byte-identical failure
set with the schema rebuilt from HEAD, pre-existing blueprint frequencyCode + react act
environment issues, unrelated to V145).

Verification: check-code-health PASS, web typecheck PASS, shared-schema build PASS,
build-cloud PASS, CRLF intact on all touched files, PLATFORM_VERSION V145,
MOBILE_APP_VERSION still V51, mobile diff empty. No SQL, NEVER pushed.

## Section 195: Analytics 2.0 - Overview / PM & Coordination / Data Quality tabs, SVG chart kit, date-range + type filters (V146, mobile V51 unchanged)

DECISIONS (Gregor, locked): the five existing tabs (SLA/OverDue/OverMargin, LJ & backlog,
Asset bad actors, Technician productivity, Audits & 5% QA) stay UNTOUCHED. NO new
dependencies - all charts are hand-rolled pure SVG. NO runtime AI - the executive
narrative is deterministic text assembled by honest rules, with an honest "nothing
remarkable" fallback. Browser print stays the sharing path. Data Quality is a
first-class tab. Overview becomes the DEFAULT tab.

MISSION 1 (chart kit): NEW components/modules/analytics/charts.tsx (267 lines, pure,
deterministic, no deps, house styling gray-200 grid / text-[11px] labels / tabular
numbers): Sparkline (inline 12-point trend), LineChart (2-3 series, y grid, <title>
tooltips, optional area fill, clickable month hit-areas), DonutChart (stroke-dasharray
segments, center total, legend, clickable segments), HeatmapCalendar (GitHub-style
~53-week day grid over the last 12 months, month labels, today marker, less/more legend,
metric-agnostic - the parent toggles the metric). All segment/bar/point callbacks feed
the EXISTING DrilldownDrawer. KpiCard in analytics-ui.tsx gained ONLY an optional
`sparkline?: number[]` prop (existing usages unchanged); ColumnChart/HBarRow/
DrilldownDrawer/downloadCsv untouched (analytics-ui.tsx 314 -> 319 lines, cap holds).

MISSION 2 (timeseries): NEW lib/analytics/timeseries.ts (143 lines, pure): monthlyBuckets
(last 12 UTC calendar months via core.ts helpers; per month created / closed /
backlogAtEnd / overdueAtEnd + drilldown WR lists; backlog identity backlog[i] =
backlog[i-1] + created[i] - closed[i] holds exactly because cancelled WRs
(core.isCancelled) are excluded from all three quantities), agingBuckets (open WRs,
edges 0-7 / 8-30 / 31-90 / 90+ days), reopenStats (reopen = completion stamp present but
current percentage < 78 and not cancelled; count + rate per PM/FJ/LJ + drilldown ids).

MISSION 3 (pm-compliance): NEW lib/analytics/pm-compliance.ts (160 lines, pure):
pmAdherence (per blueprint: on-time = closed at/before DueDate, late = closed after,
open-overdue = open with DueDate past; closed-without-due counts on-time; overall %,
overdue list, drilldowns), suppressionImpact (suppressedPmOccurrences count +
postponements = pmCoordination records with Postpone_Requested or Hold_Postponed),
coordinationStats (gate-state distribution over buildCoordinationItems(horizon 180),
impact-class distribution over V144 records, mission conflicts via
detectMissionConflicts with acknowledged = missionResolutions[missionRef] present).

MISSION 4 (data-quality): NEW lib/analytics/data-quality.ts (144 lines, pure):
per-building scorecard. Issue groups with drilldown item lists: junk-coded rooms
(/^9\d{9}$/), rooms missing Name, rooms missing NetAreaM2, CAD-vs-BIM area conflicts
(V124 areaConflict), equipment without RoomCode, equipment without Category, rooms
missing from the building's BIM model (only when a model exists for the building -
pre-fetched map building -> IFC space codes, V143 /api/bim-models catalogue pattern),
PM schedules whose blueprint no longer exists, cifmPeople stationed in a nonexistent
room. Health score = max(0, round(100 - sum(DQ_WEIGHTS[id] * count))) with documented
weights (junk 2, unnamed 1, area 1, conflict 1, equip-no-room 2, equip-no-cat 1,
bim-missing 0.5, orphan schedule 2, person-no-room 1). Every number links to a list.

MISSION 5 (Overview tab): NEW components/modules/analytics/OverviewTab.tsx (248 lines,
DEFAULT tab): headline KPI row (Open WRs with 12-month backlog sparkline, Overdue now,
SLA breach % of last 30d closures, Closed this month, median completion days PM vs FJ),
deterministic executive narrative (NEW lib/analytics/summary.ts, 63 lines: MoM backlog
delta >= 5%, intake-vs-closure, overdue concentration at >= 40% share by building/trade,
honest fallback), 12-month created/closed/backlog LineChart (clickable months ->
drilldown), Donut of open WRs by status stage (10/50/55/78/90/100 collapsed), open-by-type
HBarRows, aging HBarRows, top-5 buildings + top-5 trades by open+overdue, 12-month
HeatmapCalendar with created/closed/overdue toggle, per-tab CSV export.

MISSION 6 (PM & Coordination tab): NEW components/modules/analytics/PmCoordinationTab.tsx
(190 lines): adherence table per blueprint (clickable on-time/late/open-overdue cells ->
drilldown) + KPI cards (overall on-time %, overdue PMs, suppressions, postponements);
coordination section over V144 data: gate-state Donut (Action/Postpone/Discussion/None/
Cleared, clickable -> WR drilldown), impact-class Donut (0-4), mission-conflict count
(open vs acknowledged) with item list, postponed-items list (click -> WR popup);
empty-state text when no coordination records exist.

MISSION 7 (Data Quality tab): NEW components/modules/analytics/DataQualityTab.tsx
(177 lines): building selector (default all buildings of the active site), health-score
HBar per building (click filters), issue groups per building with severity tone chip,
count, documented "what to do" hint line and an expandable item list (inline expansion -
DrilldownDrawer is WR-only; non-WR entities are listed inline). BIM coverage fetched
client-side from the /api/bim-models catalogue + model files (same unpack pattern as
RoomRegistry). No automatic actions, text hints only.

MISSION 8 (page + filters): app/analytics/page.tsx (150 -> 195 lines): TABS now
[Overview (default), PM & Coordination, Data Quality, + the five existing unchanged];
tab grid md:grid-cols-4. Global filters gained a WR-Type select (All/PM/FJ/LJ) and the
V142 DateRangeFilter on WR CreatedDate. DOCUMENTED SCOPE: type + created-date range
apply to the WR-list tabs Overview / SLA / Long Jobs (they receive the ranged list);
Assets and Technicians keep today's semantics (building + trade only, they receive the
unranged list); Audits is findings-based and untouched.

MISSION 9 (unchanged semantics): existing five tabs' computations and exports unchanged;
V132-V145 semantics unchanged; analytics is READ-ONLY over the store (no new writes, no
new state keys, no new dependencies). Line caps hold (route 664/665, cafm-store 684/685,
portal-sync 594/600, analytics-ui 319 within module cap). New files documented above.
CRLF everywhere. No SQL. Mobile stays V51, zero mobile files (no schema change at all).

REHEARSALS (esbuild bundle of the real libs + charts, renderToStaticMarkup + jsdom,
live dev route 3000 + bundled 02-S_V1.ifc.gz):
R85 5/5 + R86 11/11 + R87 9/9 + R88 12/12 = 37/37 PASS - headline numbers hand-computed,
12-month backlog identity exact over all buckets, cancelled excluded, aging edges at
7/30/90, reopen rate per type, narrative MoM delta + concentration + honest fallback,
sparkline = 12 backlog points, adherence on-time/late/open-overdue classification,
suppression/postponement counts, gate/impact distributions, conflict acknowledged vs
open (0 when no missions), DQ exact counts per building + score formula + ordering,
hints on every group. R88b live 7/7 PASS: 02-S_V1 = 267 rooms, 60 junk rooms
(/^9\d{9}$/), 62 BIM-missing vs the bundled model - all listed, score formula stable.
R89 15/15 PASS: LineChart/Donut/Heatmap/Sparkline deterministic SVG snapshots, <title>
tooltips, empty states, donut segment + line month clicks fire drilldown callbacks
(jsdom). R90 regression: V133 36/36, V134 20/20, V134.1 15/15, R29 21/21, R77-R79 23/23,
battery 7/7 PASS (0 retries) + clean, mobile vitest unchanged (33 pre-existing failures
identical to V145 baseline).

Verification: check-code-health PASS, web typecheck PASS, build-cloud PASS, CRLF intact
on all touched files, PLATFORM_VERSION V146, MOBILE_APP_VERSION still V51, mobile diff
empty. No SQL, NEVER pushed.

## Section 196: PM regulatory references + automatic PM suspension for inactive equipment (V147, mobile V51 unchanged)

CONTEXT (customer PM decision, locked): implement EXACTLY two improvements - optional
regulatory references on PM blueprints, and automatic PM suspension for inactive
equipment. Analytics 2.0 (V146) stays as is. Explicitly NOT built: annual-plan approval,
mandatory documents, mandatory spare-parts definitions, electronic signatures.

MISSION 1 (regulatory references): shared-schema smart-pm.ts gained
RegulatoryReferenceSchema ({ id, kind: Regulation|Standard|Internal Procedure|Other,
label, reference, url? }) + REGULATORY_REFERENCE_KINDS, and
PM_LegacyChecklistStandardSchema (hence both blueprint schemas) gained
`regulatoryReferences: z.array(RegulatoryReferenceSchema).optional()` - absent = valid,
never blocks create/save/execute, no approval workflow. BaseWorkRequest
(work-requests.ts) gained the same optional field. pm-generation.ts copies
blueprint.regulatoryReferences onto every generated PM WR (same copy philosophy as
ChecklistSteps). UI: NEW components/modules/pm/BlueprintRegulatoryReferences.tsx
(add/remove rows, kind select, label + reference + optional URL) rendered by
ChecklistBuilder (state + payload + 1 render line); NEW
components/modules/pm/PmRegulatoryReferences.tsx (kind badge, label, reference, link)
rendered by PMWorkRequestPopup (1 import + 1 render line, details tab) and by
PMDetailsPanel (WR copy, blueprint fallback).

MISSION 2 (automatic PM suspension): SUSPENDING_EQUIPMENT_STATUSES =
["Out Of Service", "In Storage", "Salvaged", "Disposed Of", "Sold"]. NOT suspending:
"Repair" (explicitly temporary), "In Engineering" (commissioning), "In Service".
Legacy inputs normalize first ("Decommissioned" -> "Out Of Service", so it DOES
suspend). Granularity: PER SCHEDULE + PER EQUIPMENT - a multi-equipment schedule keeps
generating for its other equipment; location-based schedules (no EquipmentCodes) are
NEVER suspended. shared-schema: PM_Schedule gained optional `equipmentSuspensions`
([{ equipmentCode, status, reason?, suspendedAt, suspendedBy, suspendedByName,
resumedAt?, resumedBy?, resumeNote? }]). NEW lib/pm-equipment-suspension.ts (pure,
178 lines): isEquipmentPmSuspended, openSuspensionFor, isOccurrenceSuspended (due inside
ANY window open or closed, OR equipment in a suspending status today - belt and braces
for status changes made by other paths), countMissedOccurrences (tickDates over the
window), and applyEquipmentStatusSuspensions({ siteId, equipmentBefore, equipmentAfter,
schedules, now, actor }) - opens windows on every active equipment-targeting schedule of
the site on a suspending transition, closes them (resumedAt + resumeNote with the missed
count + NextDueDate advanced to the first tick strictly after the resume moment, so the
next run produces ONLY that first occurrence - no backlog) on resume; idempotent; returns
the equipment Activity entries (code, old -> new status, affected schedule ids, actor).
TRIGGER: EquipmentRegistry writeSave calls the helper and merges schedules + Activity
(+13 lines, file stays under the 600 cap). GENERATION GUARD: pm-generation.ts excludes
suspended occurrences from `planned` BEFORE planOccurrences (both the fresh and the
existing-WR re-plan pushes) and from the `processed` check, so skipped-only cycles never
advance NextDueDate and a fully suspended schedule keeps NextDueDate/frequency/anchor/
history untouched. EXISTING WRs are never cancelled/deleted/modified: a PM WR whose
equipment is suspended shows NEW pm/PmSuspensionBanner.tsx (code, status, since, reason)
in PMWorkRequestPopup (1 import + 1 render line; the file was compressed by 2
formatting-only lines to stay under the 600 cap). PmSchedulesGrid gained a per-equipment
suspension chip column with the reason in the tooltip.

MISSION 3 (mobile finding): mobile V51 parses schedules, blueprints, equipment and WRs
through the shared zod objects with STRIP-NOT-REJECT semantics (portal-sync.ts z.custom
around safeParse; zod z.object default strips unknown keys) - verified against dist: old
V51-bundle schemas strip equipmentSuspensions / regulatoryReferences and still parse;
new schemas parse legacy records clean, keep valid values, reject junk. Mobile never
generates PMs and never edits equipment Status, so nothing written back can drop the
fields. Zero mobile file changes, stays V51.

MISSION 4 (unchanged): evaluatePmGate byte-identical; SmartPM suppression semantics
byte-identical (suspended occurrences are excluded before planOccurrences, so they
neither cover nor are covered by ladder siblings; suppression logs for active equipment
unchanged); Analytics 2.0 zero changes; no SQL; route 664/665, cafm-store 684/685,
portal-sync 594/600 caps hold; existing blueprints/schedules/equipment/WRs need no
migration. CRLF everywhere.

REHEARSALS (esbuild bundle of the real pm-equipment-suspension + pm-generation +
shared-schema, live route for the battery): R91 5/5 PASS (absent=valid, junk kind
rejected, refs copied onto every generated WR, WR schema round-trip, no-refs blueprint
yields no key). R92 3/3 PASS (windows on ALL active equipment-targeting schedules,
location schedule untouched, Activity entry with code/status/ids/actor, idempotent
re-save). R93 4/4 PASS (no WR for suspended equipment, sibling still generates, fully
suspended schedule keeps NextDueDate, location schedule unaffected, NextDueDate advanced
only by processed occurrences). R94 4/4 PASS (full lifecycle: generate -> suspend (no new
WR, existing WR byte-identical, NextDueDate preserved) -> resume (window closed, missed
count in resumeNote, NextDueDate = first tick after resume) -> exactly ONE new WR at that
tick, no backlog, no duplicate). R95 5/5 PASS (Repair/In Engineering/In Service do not
suspend and PMs continue; the five statuses do; legacy Decommissioned suspends). R96 3/3
PASS (ladder winners + suppression logs for the active equipment byte-identical with a
suspended sibling vs sibling removed; nothing generated for the suspended one). R97:
V133 36/36, V134 20/20, V134.1 15/15, R29 21/21, battery 7/7 PASS + clean, mobile vitest
byte-identical to HEAD (33 pre-existing failures, same baseline), check-code-health +
web typecheck + build-cloud PASS, CRLF intact on every touched file.

Verification: PLATFORM_VERSION V147, MOBILE_APP_VERSION still V51, mobile diff empty.
No SQL, NEVER pushed.

## Section 197: PMS occurrence exceptions + cancelled-PM restoration (V148, mobile V51 unchanged)

CONTEXT (Assessment 02 roadmap, locked): V148 = items 4+5 (safe restoration of cancelled PM
occurrences, individual occurrence exceptions). V149 = integrity checks, V150 = automatic
generation engine - NOT built here. V147 committed first (53de187).

DESIGN DECISIONS (locked): NO CIFM-style stored PMSD records - normal occurrences stay
DERIVED dynamically; the ledger holds EXCEPTIONS ONLY. The ledger lives ON the PM_Schedule
record (occurrence identity embeds ScheduleId). Append-only history; the LATEST entry per
occurrenceKey wins at generation. Restore semantics: a "restored" entry re-enables planning
at the effective date (latest "moved" newDueDate for the key, else the original date).

MISSION 1 (ledger schema): PM_Schedule gained optional `occurrenceExceptions`
([{ id, occurrenceKey, originalDueDate, type: moved|cancelled|restored, newDueDate?,
reason, createdBy, createdByName, createdAt, relatedWrId? }]); superRefine: "moved"
requires newDueDate, nothing else is validated (never blocks saves). BaseWorkRequest
gained optional `replacesWrId` + `restorationReason` (set ONLY on restoration replacements).

MISSION 2 (safe restoration, item 4): NEW lib/pm-restore.ts (pure, 131 lines).
restoreCancelledOccurrence verifies the WR is really cancelled (Percentage 27) and occupies
the occurrence (PM_CycleKey match), verifies NO valid replacement already exists
(replacesWrId === cancelled id && !cancelled, or a restored ledger entry with relatedWrId),
then builds the replacement WR: id via allocateWorkRequestId (V140 rule), DueDate =
original (or a chosen new date), StartDate/MarginDate via LeadTimeDays/MarginWindowDays,
PM_CycleKey = the ORIGINAL occurrence cycle (all duplicate-prevention paths apply),
checklist from the active blueprint + withCompiledScope (inherited steps stay valid),
replacesWrId + restorationReason set, Activity entry naming the original + reason, and a
"restored" ledger entry with relatedWrId. The ORIGINAL cancelled WR is never modified,
deleted or unfrozen (byte-identical after restore - rehearsed). Generation NEVER creates
replacements for cancelled WRs; the cancelled-occupation behavior is unchanged (R100).
Analytics distinction (surgical, in lib/analytics/pm-compliance.ts pmAdherence):
obligations are counted PER OCCURRENCE (PM_CycleKey group) - a non-cancelled WR with
replacesWrId counts as the fulfillment, the cancelled original counts as cancelled only,
never fulfilled, never twice (R103 proves all three scenarios, zero double count).

MISSION 3 (exceptions move/cancel/restore, item 5): NEW lib/pm-occurrence-exceptions.ts
(pure, 200 lines): latestExceptions (latest wins), effectiveDueDateFor, applyExceptionToPlan
(cancelled removed ENTIRELY before planOccurrences - same hook style as the V147 suspension
exclusion; moved/restored re-planned at the EFFECTIVE date with originalDueDate kept for
identity), isOccurrenceCancelled, findOccurrenceWr, moveOccurrenceWithWr (reason mandatory;
unstarted WR shifts DueDate/StartDate/MarginDate by the same offset + Activity entry;
STARTED or COMPLETED WR => move REFUSED as unsafe), cancelOccurrence (REFUSED when any WR
exists for the occurrence - WRs are never silently cancelled), restoreCancelledOccurrence
(ledger "restored" entry). GENERATION INTEGRATION (pm-generation.ts): planned occurrences
pass through applyExceptionToPlan before planOccurrences; winners are keyed by the effective
date; the created WR carries the effective dates but PM_CycleKey = ORIGINAL rhythm date;
NextDueDate advances from the rhythm position only (never double-steps; ledger-cancelled
and suspended occurrences never count as processed). V147 composition: suspension is
re-checked on BOTH rhythm and effective dates and always wins; neither feature resurrects
the other's exclusions. PREVIEW/UI: NEW pm/PmOccurrenceExceptionsModal.tsx (upcoming
occurrences via tickDates with amber moved / strikethrough cancelled / green restored
markers, Move|Cancel|Restore with mandatory reason + consequence preview; authorization =
canDefinePMSchedule, the same schedule-edit gate as the smart-pm page) opened from a new
"Exceptions" column in PmSchedulesGrid; NEW pm/PmRestorePanel.tsx ("Restore / Create
replacement PM", mandatory reason) rendered in PMWorkRequestPopup with 1 import + 1 render
line (file kept at 599 under the 600 cap via two formatting-only line joins).

MISSION 4 (unchanged): deterministic scheduling math byte-identical (frequency, anchor,
PM_FREQUENCY_RANKS, getPmCycle, tickDates); SmartPM planOccurrences/collision windows
byte-identical; SuppressedPmOccurrence + reconcileOpenPMs untouched; no floating
scheduling / weekend shifting / end dates / PM notifications / separate PMS calendar /
version rollback / new Excel reports; historical WRs never modified to make tests pass.
Caps hold (route 664/665, cafm-store 684/685, portal-sync 594/600, popup 599/600,
EquipmentRegistry untouched). CRLF everywhere. No SQL. MOBILE FINDING: verified against
dist - old V51-bundle schemas STRIP occurrenceExceptions / replacesWrId /
restorationReason and still parse (never reject); new schemas parse legacy records clean,
keep valid values, reject "moved" without newDueDate; mobile never generates PMs or edits
statuses, so nothing written back can drop the fields. Zero mobile files, stays V51.

REHEARSALS (esbuild bundle of the real libs): R98 5/5 PASS (move 15 Mar -> 22 Mar with
reason; ledger entry correct; other rhythm dates + frequency/anchor unchanged; preview
marker; generation creates ONE WR due 22 Mar with the 15 Mar original cycle key; repeat =
zero duplicates; NextDueDate advances once to 15 Jun). R99 5/5 PASS (cancel 15 Jun with no
WR; excluded from plan and generation; restore appends entry; latest-wins; next generation
creates exactly one WR due 15 Jun; ledger holds both entries). R100 8/8 PASS (cancelled-WR
lifecycle: generation does NOT regenerate cancelled WRs; restore creates replacement with
replacesWrId + reason + original cycle key + instances; original byte-identical; second
restore refused; post-restore generation zero duplicates; adherence counts replacement
exactly once open and once late when completed; cancelled-only counts neither). R101 6/6
PASS (move refused when WR started/completed; reason mandatory; ledger-cancel refused when
a WR exists; restore refused when WR not cancelled). R102 4/4 PASS (plan-level: control
collision yearly-wins; moved occurrence leaves the window with no spurious suppression;
cancelled occurrence removed so the yearly sibling plans normally; generation smoke shows
the relocated WR; suppression logs elsewhere identical). R103 3/3 PASS (analytics: three
scenarios, zero double counting). R104 regression: V133 36/36, V134 20/20, V134.1 15/15,
R29 21/21, V147 R91-R96 25/25, battery 7/7 PASS + clean, mobile vitest byte-identical to
HEAD (33 pre-existing failures, same baseline), check-code-health + web typecheck +
schema build + build-cloud PASS, CRLF intact on every touched file, no SQL.

Verification: PLATFORM_VERSION V148, MOBILE_APP_VERSION still V51, mobile diff empty.
No SQL, NEVER pushed.

## Section 198: Unified FJ SLA engine, mobile parity and server validation (V151, mobile V52)

CONTEXT (Assessment 03 roadmap, locked): V151 = item 1 - ONE authoritative SLA calculation for
every Fast Job origin (web, mobile, server fill, backfill). V152 = external-area FJs + duplicate
detection, V153 = hold reasons + cancellation reason, V154 = server-side transition governance,
V155 = dissatisfaction UI + Helpdesk self-service. Explicitly excluded (NOT built): automatic SLA
escalation, self-service status tracking, problem-type taxonomy, criticality-based SLA, email
notifications, FJ archives, bulk completion, multi-trade FJs. NO SQL. Never pushed.

DESIGN DECISIONS (locked):
- ONE ENGINE, physically moved to packages/shared-schema/src/fj-sla.ts (computeFjSla,
  slaStoredDate, findSlaRule, describeRule, isHoliday/isWeekend/isBusinessDay,
  nextBusinessMorning, toLocalIso, WEEKEND_HOLIDAY_WARNING, SlaComputation) plus the pure
  getSiteSlaConfigFromState(state, siteId) (synced siteSlaConfig, else defaultSiteSlaConfig).
  apps/web-portal/lib/fj-sla.ts is now a pure re-export facade (module-map rule) - every existing
  web import (fj-factory, FastJobModal, fj-satisfaction, people-seed) works untouched and is
  byte-identical (R105: 9/9 deterministic fixtures identical pre-move vs shared engine AND vs
  the facade; the invalid-date fixture falls back to new Date() by design).
- The engine clock is MACHINE-LOCAL (getHours()). Server (Render) runs UTC, so any server-side
  use compensates: computeAtOffset shifts the input by (siteOffset - machineOffset) so the
  engine's local getters always see the SITE wall clock. Verified identical fills under
  TZ=Europe/Ljubljana, TZ=UTC and TZ=America/New_York (R108-unit 7/7 x2 TZ, R109 FILLHASH
  identical x3 TZ).
- Server TRUSTS present SLA values (manual adjustments are sacred) and only FILLs missing/null
  ones; invalid shapes are logged with a named [cafm-fj-sla] line, never block sync.
- Mobile urgency stays NORMAL (no urgency picker; same default as the web form). Trade comes
  from the V140 mobile trade selector. Queue format UNCHANGED (fields ride inside the WR
  record; verified no strip through BaseWorkRequestSchema).

MISSIONS:
- M1 engine move: packages/shared-schema/src/fj-sla.ts (moved verbatim, imports -> ./sla.js),
  exported from the shared index; web lib/fj-sla.ts = pure re-export facade; web
  lib/fj-satisfaction.ts getSiteSlaConfig delegates to the shared getSiteSlaConfigFromState and
  keeps the web-only dissatisfaction-recipient seeding on fallback (behavior unchanged).
- M2 mobile V52 SLA parity: NEW apps/mobile-app/src/lib/fj-sla-mobile.ts mobileFjSlaFields()
  computes SLA offline via the shared engine + the site config from the locally synced
  siteContext (portal-sync now includes siteSlaConfig in the siteContext blob, same line, no
  growth; fallback defaultSiteSlaConfig when nothing synced yet). Both FJ creation sites in
  App.tsx (handleCreateMobileFJ + follow-up FJ) populate exactly the web field list:
  SlaTargetLabel, SlaStartAt, SlaDueAt, SlaMarginAt, DueDate, MarginDate, Urgency, UrgencyCode
  (NORMAL), JobID ('JOB-<stamp>'). Mobile has no intake-channel concept - IntakeChannel stays
  web-only. Release: MOBILE_APP_VERSION 'V52', sw cache 'cafm-mobile-v52' (source AND built
  public/mobile/sw.js), IndexedDB unchanged (cafm-mobile-app-db v1, 12 stores, queue format
  frozen since V50/V51).
- M3 web parity acceptance (R106): same trade/urgency/reference time through buildFastJobWR
  and the mobile path produce equivalent SlaStartAt/SlaDueAt/SlaMarginAt/DueDate/MarginDate -
  4/4 PASS (business day, weekend deferral, pre-holiday, 24x7-vs-business rules).
- M4 server guard: NEW apps/web-portal/lib/server/fj-sla-guard.ts, wired with ONE line in
  route.ts (applyFjSlaGuard wraps the merged state; route stays at its cap). For every FJ
  arriving: fills ONLY null SLA fields (recomputed from CreatedDate/trade/urgency + the site
  config in the saved state); terminal (Percentage 27/100) and Cancelled FJs are never filled;
  present values are never overwritten, only shape-validated (SlaStartAt <= SlaDueAt <=
  SlaMarginAt + slaStoredDate consistency) with a named [cafm-fj-sla] warn line; never blocks.
  Creation instant: UpdatedAt's time-of-day is trusted only when its date matches CreatedDate
  (the delta path re-stamps UpdatedAt to receive time), else CreatedDate T12:00.
  TIMEZONE: server recompute computes with BOTH +01:00 and +02:00 (Slovenia DST) and accepts a
  match with either for validation; fills use the offset implied by the CreatedDate month (EU
  DST rule). KNOWN LIMITATION: the month rule can be off by a few days in the DST switch weeks;
  client-created values are trusted as-is, so this only affects server-side fills.
- M5 backfill: NEW scripts/cafm-fj-sla-backfill.cjs (backup-state.cjs/cafm-battery.mjs
  pattern). report = read-only GET, counts non-terminal FJs (Percentage !== 27 && !== 100,
  not Cancelled) with null SLA grouped by origin evidence (JobID / OriginatingWR_ID / other),
  writes plan JSON + prints before-stats. apply = own timestamped local backup under
  cafm-state-backups/, then ONE normal revision-checked delta POST (retry-on-409 max 3 on a
  fresh re-read, NO forceReset), filling ONLY null fields; manual non-null never touched;
  terminal/cancelled never touched; idempotent. Fill math imports the shared engine from
  packages/shared-schema/dist and compensates the machine offset (TZ-independent, R109).
- M6 analytics honesty: ZERO analytics redesign. The V146 SLA tab counts mobile-created FJs
  simply because the fields now exist (M6 rehearsal 5/5: mobile FJ appears in
  slaKpis/currentOverdue with correct due/margin).

REHEARSALS (all PASS): R105 engine-move parity 9/9 + facade 9/9; R106 web/mobile equivalence
4/4; R107 offline mobile FJ survives schema parse + push, server does not overwrite client SLA,
manual adjustment sacred (live 9/9 incl. R108); R108 server fill exactly-once/idempotent,
invalid shape named-logged + never blocks (live 9/9 + unit 7/7 under 2 TZs); R109 backfill
offline mixed fixture 8/8 under 3 TZs (identical FILLHASH), live report counts + apply
idempotent (0 remaining) + 409 retry path verified; R110: V133 36/36, V134 20/20, V134.1 15/15,
R29 21/21, V147 R91-R96 25/25, V148 R98-R103 35/35, battery A-E + clean PASS, mobile vitest
33 failed / 75 passed = byte-identical pre-existing baseline, check-code-health + web/mobile/
schema typecheck + build-cloud PASS, CRLF intact, no SQL.

WHAT MUST NOT CHANGE (held): web SLA results byte-parity, evaluatePmGate, SmartPM, V132-V148
semantics, 409->null revision semantics, sync-log upsert rules, IndexedDB format, no new state
collections, no email/escalation features. Render/Supabase unaffected (no SQL).

DEPLOY (Gregor, after push): git push -> Render -> Ctrl+F5 -> sidebar 'V151' -> phone PWA
reopen -> 'CAFM Mobile - V52'. Live checks: (1) offline FJ on the phone, Sync Now, open on web:
SLA target/due/margin populated + appears in SLA analytics; (2) equivalent web FJ side-by-side;
(3) node scripts/cafm-fj-sla-backfill.cjs report (CAFM_SYNC_TOKEN in env), read counts, then
apply --yes if they look right; (4) old manually adjusted FJs unchanged.

## Section 201: PMS integrity checks - observe-only Data Quality detectors (V152, mobile V52 unchanged)

CONTEXT (Assessment 02, item 2; brief C:\Projects\cafm-code-handover-v149-pms-integrity-checks.md,
renumbered: the repo was already at V151/Section 198 when this round ran, so it lands as V152 and
Section 201 - 199/200 stay reserved for the delivered V156/V160 briefs). Runs on top of V151
(6daf8f4). OBSERVE-ONLY: no automatic fixes, no writes, no generation changes. Web-only; mobile
diff empty; NO SQL; no new dependencies. These detectors prepare V150: automatic generation must
NOT run against a site failing cancelledPmOccupation or invalidPmsReferences (V150 wires that
pre-flight; this round only provides the detectors - design note, no wiring now).

MISSION 1 - detection model: NEW lib/analytics/pm-integrity.ts (pure, re-exported through the
analytics-engine facade). Four detector groups returning labeled items {id, label, sub, link}
with ZERO writes; staleness windows are documented constants (STALE_OCCURRENCE_DAYS = 30,
STALE_NEXT_DUE_DAYS = 30):
- A cancelledPmOccupation (high): PM WR with Percentage 27 + PM_CycleKey where NO WR has
  replacesWrId = this WR_ID, the schedule's occurrenceExceptions has NO "cancelled" entry for
  the occurrenceKey, and the cycle due date is older than 30 days - stuck in limbo, generation
  skips it forever. Hint: restore via the WR restore panel (V148) or ledger-cancel.
- B orphanedSuppressionRecords (medium): suppressedPmOccurrences whose schedule/equipment no
  longer exists, duplicate suppressions for one occurrence, suppressions for a past occurrence
  that already has a WR (outlived their purpose), equipmentSuspensions naming equipment gone
  from the registry. Hint: clean-up guidance only.
- C invalidPmsReferences (high): schedules referencing a missing blueprint, target equipment
  codes absent from the registry, location targets (BL:/FL:/RM: pmTargetKey) pointing at
  deleted buildings/floors/rooms; the item names the dangling reference explicitly.
- D staleInconsistentSchedules (medium): active schedules whose NextDueDate is >30 days behind
  the rhythm position (nextTickOnOrAfter) while nothing legitimately excludes generation -
  isOccurrenceSuspended gates V147-suspended schedules OUT (no false positives); meter-based
  schedules are info-level items (generation impossible until meter readings, V162);
  sharedAnchorDate schedules whose NextDueDate is not on the rhythm; suspension records on
  inactive schedules.
Reuse gates (grep-verified R115a): occurrenceKey, nextTickOnOrAfter, shiftDays (pm-suppression),
isOccurrenceSuspended (pm-equipment-suspension), pmTargetKey, createPMCycleKey (shared-schema)
imported, never reimplemented. Known dead end surfaced, not fixed: meter-based schedules throw
'requires a meter reading' on generation until V162.

MISSION 2 - Data Quality integration: the four groups register in data-quality.ts DQ_WEIGHTS
(weights 2/1/2/1 - dangling references and stuck cancellations undermine generation trust like
orphanSchedule/equipmentNoRoom; suppression hygiene and staleness are cleanup-level). They are
SITE-level findings, attached as a new `siteIssues: DqIssueGroup[]` field on DataQualityReport -
the least invasive spot: per-building model and scoring untouched (R115d: pre/post bundles produce
byte-identical building groups; the existing 9 groups' counts are unchanged). DqIssueItem gained
an optional observe-only `link` for drilldowns. Totals include the site groups additively.
DataQualityTab renders a "Site-level PMS integrity" section above the building sections with the
same expandable group UI plus link buttons: occupation items -> /preventive-maintenance?wr=<id>
(WR popup), schedule/suppression items -> /smart-pm, reference items -> /equipment?eq=<code> or
/locations. CSV export gains site rows. Hint text only, never a write.

MISSION 3 - V150 design note: V150's automatic generation pre-flight must refuse sites failing
cancelledPmOccupation or invalidPmsReferences. Not wired here.

REHEARSALS (all PASS): R111 detector A (stale cancelled flagged; replacement / ledger-cancel /
inside-window NOT flagged; WR link present) 5/5; R112 detector B (deleted schedule/equipment,
duplicate, past-with-WR flagged; healthy and retired-equipment suspensions NOT flagged) 7/7;
R113 detector C (missing blueprint/equipment/room/building flagged with named references;
healthy NOT flagged) 5/5; R114 detector D (stale flagged; V147-suspended NOT flagged; meter
info-level; anchor mismatch; inactive-schedule suspensions) 5/5; R115 reuse gates + zero writes
(pure) + existing 9 DQ groups byte-identical pre(HEAD)/post + additive siteIssues/totals 6/6.
Regression: V147 R91-R96 25/25, V148 R98-R103 35/35, V151 R105 9/9, R106 4/4, R107+R108 9/9,
R108-unit 7/7 (TZ=UTC), R109 8/8, M6 5/5, battery A-E + clean PASS, health + web/mobile/schema
typecheck + build-cloud PASS, CRLF intact, mobile diff empty, no SQL.

ACCEPTANCE: four PMS integrity groups live in Data Quality with record links, observe-only,
reusing V147/V148 machinery, existing groups untouched, no false positives on legitimately
suspended/occupied occurrences. Schema changes: NONE. ESA POC implications: the Data Quality tab
now surfaces PMS integrity per site as the pre-flight signal V150 will enforce.

## Section 202: Automatic unattended PM generation (V153, mobile V52 unchanged)

CONTEXT (Assessment 02; brief C:\Projects\cafm-code-handover-v153-auto-pm-generation.md, base
dc83b92 = V152, so this lands as V153 / Section 202 with no renumbering). Web-only; mobile diff
empty; NO SQL; no new scripts/ files; not pushed. Design (locked): INFRASTRUCTURE-INDEPENDENT -
no Render cron, no pg_cron, no daemon, no service-worker timer, no setInterval. The only triggers
are (a) piggybacking on store data arriving/changing in a privileged browser session and (b) the
existing manual button. Pre-flight reuses the V152 detectors: unattended generation NEVER runs
against a site failing cancelledPmOccupation or invalidPmsReferences (manual stays allowed - the
human knowingly overrides).

MISSION 1 - planner: NEW lib/pm-auto-generation.ts (pure):
- PmAutoGenerationSettingsSchema / PmAutoGenerationSettings { enabled, horizonDays (1..365,
  matching the generatePMWorkRequests horizon limit), lastRunDate?, lastResult? }; DemoData gains
  optional pmAutoGeneration (cafm-data.ts) and the server stateSchema declares it (route.ts, one
  appended field on the siteSlaConfig line - route stays at 664 lines) so saves don't strip it
  (live round-trip verified); absent = disabled; zod strip-safe for old mobile bundles.
- AutoGenerationPlan = disabled | already-ran | blocked{reason} | ready{next}.
- planAutoPmGeneration({ data, siteId, today, now, actor }): disabled when settings
  absent/off; already-ran when lastRunDate === today (UTC date); pre-flight via pmIntegrityGroups
  (IMPORTED from ../analytics/pm-integrity, never forked) - cancelledPmOccupation or
  invalidPmsReferences with any item -> blocked naming group(s)+count(s), NEVER returns next and
  NEVER stamps; generation via generatePMWorkRequests (WRAPPED, never modified) mode "horizon"
  over ALL active schedules of the site (no trade filter - unattended has no user trade context;
  difference vs the manual page's order list, which also filters by blueprint/trade/target
  validity, is noted in the report), wrapped in try/catch -> blocked with the error message,
  nothing escapes; ready builds next exactly like the manual persist (workRequests,
  suppressedPmOccurrences, schedules merged by ScheduleId, rephasePmAssignments +
  validateBlueprintFamilies from ./pm-orders) then stamps lastRunDate=today and
  lastResult{date, generated, skipped}. A 0-WR run still stamps (prevents per-request rescans;
  the stamp produces no change-log entries - pmAutoGeneration is not a change-log type).
- canAutoGenerate(permissions) + runAutoGenerationOnce({...commit}): the piggyback runner - gates
  on canGeneratePM_WR, plans, and on ready performs exactly ONE commitSnapshot-style save; any
  commit failure is swallowed WITHOUT stamping and the next piggyback retries. Multi-user race
  safe by design: duplicate-skip via PM_CycleKey, or the loser abandons unstamped on the
  revision race.

MISSION 2 - agent: NEW components/modules/PmAutoGenerationAgent.tsx (client, renders null),
mounted in lib/hooks/useApp.tsx inside CafmStoreProvider next to ScopedAppProvider (+2 lines,
useApp 89->91). useEffect on data/site changes: skips when data not ready or the user lacks
canGeneratePM_WR (silent, no stamp); otherwise runAutoGenerationOnce with commitSnapshot
{ optimistic: true }. Loop safety: the stamp changes data -> effect re-runs -> already-ran.
No intervals, no setTimeout chains.

MISSION 3 - settings UI: Smart PM tab 3 gained a compact "Automatic generation" panel (enabled
toggle + horizon days + status line), editable only by SuperAdmin/SiteAdministrator - the same
client-side gate pattern as /sla-settings (stays client-side until the V180 server-permission
round, noted here). Status shows lastRunDate/lastResult, a live-computed blocked reason with a
link to /analytics (Data Quality tab, where the V152 site-level groups live), or "due". Saving
rides the existing persist() path (normal store save, change log untouched). Per-site via the
active site's DemoData.

MISSION 4 - manual generation byte-identical: Generate button, mode/horizon controls and
Reconcile & Suppress untouched.

REHEARSALS (all PASS, R116-R124 24/24): throttle/UTC-rollover/loop-safety/disabled (R116);
pre-flight cancelled occupation blocked with named group + no stamp + replacement-not-blocked
(R117); dangling blueprint blocked (R118); generation throw caught -> blocked, nothing escapes +
meter-based fixture never crashes the planner (R119; honest note: in horizon mode a
blueprint-bound meter-based schedule is re-rhythmed by its blueprint and generates - the
nextDue meter-throw path was not reachable in these fixtures; reported, not fixed, per the
wrapped-function rule); parity with a direct generatePMWorkRequests horizon call
(id/timestamp-insensitive deep-equal, actor carried) (R120); permission gate (R121); conflict
abandonment without stamp (R122); strip-safety + server stateSchema field + live round-trip +
mobile diff empty (R123); change-log: ready save yields pmSchedule.change entries and NO
pmAutoGeneration entries (R124; observed quirk reported, not fixed: diffCollection's
{ changed: false } modes argument drops the default created:true, so workRequest.created entries
are not emitted - pre-existing, untouched).
Regression: V147 25/25, V148 35/35, V151 R106 4/4 + R107/R108 9/9, V152 R111-R115 28/28,
battery A-E + clean PASS, health + web typecheck + build-cloud PASS, CRLF intact,
route.ts 664 / cafm-store 684 (untouched) / useApp 91, mobile V52 diff empty, no SQL.

KNOWN HONEST LIMITS: live multi-browser behavior is only provable in production - rehearsals are
fixtures; server-side scheduling is OUT of scope by design (client piggyback only); the
workRequest.created change-log quirk and the meter-based horizon behavior are reported, not fixed
(generatePMWorkRequests is wrapped, never modified).

## Section 203: Module access control completion (V154, mobile V52 unchanged)

CONTEXT (brief C:\Projects\cafm-code-handover-v154-module-access-control.md, base 7da3123 = V153,
so this lands as V154 / Section 203 with no renumbering; 199/200 stay reserved for V156/V160).
Web-portal only; packages/shared-schema/src untouched (grep gate R131a); apps/mobile-app untouched
(R131b; version.ts V52, sw.js cafm-mobile-v52); NO SQL; no new scripts/; not pushed.

HONEST FRAMING (verbatim in spirit): all enforcement here is CLIENT-SIDE until identity exists
(V173 strict actor / ESA SSO). The shared CAFM_SYNC_TOKEN still hands the full site blob to any
caller, so this is UI-level access control, not data security.

MISSION 1 - gate: NEW components/common/ModuleAccessGate.tsx - { moduleKey, title, children };
when useApp().moduleAccessDenied(moduleKey) it renders the same no-access card style and copy as
WorkRequestsWorkspace (title + "Your access profile does not include this module. Ask an
administrator to restore it under People & Permissions -> Person Permission Exceptions."). The
existing checks in WorkRequestsWorkspace and GroundStationsWorkspace are untouched.

MISSION 2 - mount: the gate is mounted in the PAGE file of all 13 previously unguarded modules
(locations, floor-plans, bim-viewer, equipment, desk-reservations, smart-pm, technical-audits,
audit-assurance, scheduler, mission-control, coordination-hub, import-export, analytics), each
with its catalog key and title, so the workspace never loads for a revoked person. The 4
already-guarded workspaces (PM/FJ/LJ/groundStations) keep their existing checks.

MISSION 3 - catalog completion: PERSON_MODULE_CATALOG gained { key: "changeLog", label
"Change Log", href: "/change-log" } (now 18 entries) and the change-log page mounts the gate -
previously a real module with no revocation path. No other routes added: /freezes, /audits,
/rate-fj, /sla-settings and /admin/* stay out of the catalog by design (/admin/rbac is never
revocable; administration stays role-governed).

MISSION 4 - assigned-only queue scope (the dead-letter permissions enforced): useWorkRequestsQueue
now computes readAll = canAccess("workRequests.readAll") and, when false, scopes the queue's
workRequests to (AssignedUserIds includes activePerson) OR (CreatedBy === activePerson) for ALL
THREE queues (PM/FJ/LJ), applied before every existing filter so counts/groups/drilldowns stay
consistent. Deny-wins default: a person with neither permission (StandardEmployee) is also
assigned-only; SuperAdmin always passes. Drift note: the brief named wr.AssignedToUserId, but that
field exists only on LJAcceptanceGate - the WR carries assignment as AssignedUserIds[], so the
rule is implemented with AssignedUserIds (same semantics). When scoped, WorkRequestsWorkspace
renders a dismiss-free banner "Assigned-only view: you see work requests assigned to you or created
by you." No changes to coordination hub, analytics, or other consumers of data.workRequests.
canAccess/applyPersonExceptions semantics untouched (denies win; grants never apply to
HARD_LOCKED_FEATURES; workRequests.readAll is NOT hard-locked, so exceptions.added can grant it -
asserted in R128c/d).

MISSION 5 - deep link: RBACDashboard People Directory gained a per-person "Access…" action
(KeyRound button) that switches to the roles tab's exceptions sub-view with that person
preselected: openAccessFor resolves the profile id, setRolesView("exceptions"), and
<PersonPermissionExceptions key={exceptionPersonId} initialPerson={...} /> remounts with the person
preselected (new optional initialPerson prop, tri-state editor unchanged).

REHEARSALS (all PASS, R125-R131 30/30): R125 gate unit (revoked -> card, children not rendered;
allowed -> children; SuperAdmin never blocked); R126 catalog coverage grep gate (every catalog href
page-mounts the gate or is one of the 4 pre-guarded workspaces; 18 entries incl. changeLog); R127
assigned-only scope across PM/FJ/LJ (scoped sees W1+W2 not W3; readAll sees all; SuperAdmin passes;
StandardEmployee deny-wins); R128 exceptions outrank roles (removed denies, added grants since
not hard-locked, real roleHasPermission facts, real canAccess deny-wins source); R129 changeLog
module (route key, page gate, /admin and out-of-scope routes absent); R130 deep-link wiring;
R131 grep gates (no shared-schema/src diff, no mobile diff, V52/v52 intact).
Regression: V147 25/25, V148 35/35, V151 R106 4/4 + R107/R108 9/9 (live), V152 R111-R115 28/28,
V153 R116-R124 24/24, battery A-E + clean PASS (disk-backend rehearsal stack after the rehearsal
PG cluster's system catalog was lost - rebuilt as a seeded disk-backend dev server, noted honestly),
health + web typecheck + build-cloud PASS, CRLF intact, no SQL.

KNOWN HONEST LIMITS: client-side enforcement only until identity (V173/ESA SSO); the shared sync
token still returns full site state; rehearsals are fixtures, live behavior is proven in production.

## Section 204: WebGL crash hardening + error boundaries + chunk recovery (V155, mobile V52 unchanged)

Web-portal only; ZERO changes under apps/mobile-app, packages/shared-schema, scripts/; no SQL; no new npm dependencies (the probe uses the plain canvas API); never pushed.

IN-THE-WILD DIAGNOSIS (17-12, second laptop): repeated "THREE.WebGLRenderer: A WebGL context could not be created. Reason: ... GL_VENDOR = Disabled, GL_RENDERER = Disabled, Sandboxed = yes" then "Error: Error creating WebGL context." thrown from the page chunk during the React commit phase; the whole app died with Next.js's generic "Application error: a client-side exception has occurred". Root cause: that browser has WebGL disabled (hardware acceleration off / corporate GPU policy). The same console also showed "Browser storage quota exceeded after cleanup ... cafm-demo-data-v24:02-ESOC" - the KNOWN browser storage bloat issue confirmed on a second machine; it is NOT part of this round and remains open, tracked separately.

- M1: components/modules/BIMViewer.tsx (741 -> 771 lines, net +30, hard cap 800): exported probeWebglSupport(doc = document) - plain throwaway-canvas probe, try { webgl2 || webgl } catch -> false. The scene-bootstrap useEffect now probes BEFORE any THREE object is created: if (!probeWebglSupport()) { setWebglUnavailable(true); return; }. Belt-and-braces: `new THREE.WebGLRenderer({ antialias: true })` is wrapped in try/catch; on throw the same flag is set and the effect returns with no cleanup referencing half-built objects. When webglUnavailable the viewer container is replaced by a rose alert panel (role="alert"): title "3D viewing is unavailable", body "WebGL is disabled or unsupported by this browser/GPU, so the 3D model cannot be rendered. All other modules keep working. Ask IT to enable hardware acceleration (check chrome://gpu), or use another device." ModuleAccessGate on /bim-viewer stays outermost; store/save paths, 409 semantics untouched.

- M2: NEW app/error.tsx (~60 lines): client segment error boundary - full-page card "Something went wrong" + error message text (never a stack) + digest + primary "Reload" (window.location.reload()) + hint "If this started right after a deployment, hard-refresh with Ctrl+F5 first."; full error logged via console.error in useEffect.

- M3: NEW app/global-error.tsx (~30 lines): root-level fallback rendering its own <html><body> with the same card + Reload, for errors escaping the root layout.

- M4: NEW components/common/ChunkRecovery.tsx (~25 lines), mounted ONCE in AppProvider (lib/hooks/useApp.tsx 91 -> 93, +2): window "error" listener matching the post-deploy stale-bundle signatures ("ChunkLoadError", "Loading chunk", "Failed to fetch dynamically imported module") performs ONE sessionStorage-guarded window.location.reload() - flag cafm-chunk-reload-at with timestamp, at most one reload per 30 s, never a loop; unrelated errors ignored; storage failures swallowed rather than risk a loop. The app now self-heals after future deployments on previously-visited machines.

- M5: docs (this section + VERSION-HISTORY).

REHEARSALS (all PASS, R132-R137 21/21): R132 probe unit (getContext null -> unsupported; webgl fallback -> supported; getContext throwing -> unsupported, nothing escapes; jsdom real document -> unsupported, no throw); R133 BIMViewer render (renderer-throw bundle -> fallback panel, no uncaught throw, no orphan canvas; fallback copy names WebGL + chrome://gpu; probe-null path returns before any THREE object); R134 segment boundary (card shows message + digest, no stack; Reload + Ctrl+F5 hint; console.error captured on mount); R135 global boundary renders standalone html/body + Reload; R136 chunk recovery (ChunkLoadError -> exactly one reload; second within 30 s -> none; unrelated message -> none; after backdating the flag 31 s -> one more, still bounded); R137 grep gates (mobile/schema/scripts diff empty; BIMViewer +30 <= 30 and <= 800; useApp +2 <= 5; deps+devDeps unchanged vs HEAD 23; all 5 touched files CRLF-clean).
Regression: V147 R91-R96 25/25, V148 R98-R103 35/35, V151 R106 4/4 + R107/R108 9/9 (live dev server, disk backend), V152 R111-R115 28/28, V153 R116-R124 24/24, V154 R125-R131 30/30, battery A-E + clean PASS, check-code-health PASS, web-portal typecheck PASS, build-cloud PASS, CRLF intact, no SQL, not pushed.

KNOWN HONEST LIMITS: the second laptop's disabled WebGL is an ENVIRONMENT problem (IT should enable hardware acceleration; corporate policies can force it off) - this round makes the app degrade gracefully instead of crashing; live verification must happen on that laptop after the deploy. The storage-quota warning seen on the same laptop is the separate known issue, still open. Rehearsals are jsdom fixtures; the 3D happy path itself is unchanged code.

## Section 205: PM content access control (V156, mobile V52 unchanged)

Web-portal only; ZERO changes under apps/mobile-app, packages/shared-schema, scripts/; no SQL; never pushed. The new keys live in the existing profile.permissionExceptions added/removed string arrays, so no schema change. Mobile PM details do NOT honor the new keys at V52 (future mobile round).

Three levels, all default-allowed and DENY-ONLY (two-state Default/Denied, no grant state: the default is already full access, and per-tab edit grants would bypass the role laws). Deny-wins semantics; grants never bypass role laws or HARD_LOCKED/role-determined flags; SuperAdmin never restricted (callers get undefined exceptions, exactly like moduleAccessDenied); terminal/status read-only WR laws and SLA role laws untouched; /admin/rbac never revocable; 409 semantics and useCafmStore/commitSnapshot untouched.

1. Module level (exists since V154, untouched): module.preventiveMaintenance = master switch (sidebar + ModuleAccessGate).

2. View level, NEW keys pmView.queue / pmView.hub: which of the two PM views the person sees. WorkRequestsWorkspace filters the switcher, falls back to the first allowed view when the current/?view=hub deep-linked view is denied, and shows the same no-access card as ModuleAccessGate when BOTH are denied while the module itself is allowed. Hub -> open-WR with queue denied opens the popup on top of the hub instead of switching views.

3. Tab level, NEW keys pmTab.details / pmTab.laborPartsCompletion / pmTab.slaCostsKpis / pmTab.attachedDocuments / pmTab.pmFollowUp / pmTab.auditLog / pmTab.checklist / pmTab.teamAlignment: visibility of the 8 PMWorkRequestPopup tabs. A denied tab is removed from the nav AND can never be active (initialTab pointing at a denied tab falls back to the first visible tab; a clamp effect keeps activeTab visible if exceptions change while open).

4. Tab editability, NEW keys pmTabEdit.<same 8 keys>: DENY-ONLY. removed = the tab renders read-only: the existing mechanisms are tightened per tab (Labor fieldset + Assign button disabled, details setInstallation gated, SLA/documents/checklist/follow-up panels receive a blocked update callback, checklist executor cannot open, closure-draft commit blocked) AND a belt-and-braces guard in updateWorkRequest rejects any write while the active tab is edit-denied (alert "This tab is read-only for you."). Grants (added) are a documented no-op; the Exceptions UI renders these keys two-state, never grantable.

- NEW lib/pm-content-access.ts (pure): PM_VIEW_CATALOG (2), PM_TAB_CATALOG (8, key <-> TABS label), resolvePmViews / resolvePmTabs / isPmTabEditDenied, key builders, and usePmContentAccess() (resolves the active person's exceptions; undefined for SuperAdmin). TABS + STATUS_CHOICES moved here from PMWorkRequestPopup.tsx so the popup stays under its 600-line hard cap (599 -> 598); the popup only imports them.
- Enforcement: WorkRequestsWorkspace (view level) and PMWorkRequestPopup (tab level) - the popup is shared by all 8 mount sites (queue, scheduler, smart-pm, analytics, technical-audits, BIM, equipment, craftperson shifts), so tab-level rules apply everywhere at once.
- Exceptions UI: PersonPermissionExceptions gained a "Preventive Maintenance content" section listing all 18 keys (2 views + 8 tab visibilities + 8 tab edit rights), two-state Default/Denied, saved into the same exceptions arrays with updatedBy/updatedAt (346 -> 380 lines).

REHEARSALS (all PASS, R138-R143 38/38): R138 views (queue/hub denied -> filtered switcher, both denied -> no-access card, ?view=hub with hub denied -> queue fallback, module denied beats all pmView/pmTab keys, deny-wins units); R139 tabs (each of the 8 pmTab keys denied -> tab absent from nav, initialTab fallback, click-through never selects a denied tab, SuperAdmin sees all 8, resolver order); R140 tab edit (labor fieldset+assign disabled, SLA panel write blocked, checklist executor stays closed, updateWorkRequest guard alerts + store untouched, added key no-op, SuperAdmin unaffected, all 8 keys unit); R142 exceptions UI (18 keys render, no Grant button, Deny persists removed + updatedBy/updatedAt); R143 grep gates (schema/mobile/scripts empty, popup 598 <= 600, TABS imported from lib, mobile V52/sw v52, CRLF).
Regression: V147 25/25, V148 35/35, V151 R106 4/4 + R107/R108 9/9 (live), V152 28/28, V153 24/24, V154 30/30, V155 R132-R137 21/21, battery A-E (7/7) + clean, health + typecheck + build-cloud PASS, CRLF intact, no SQL, not pushed.

KNOWN HONEST LIMITS: client-side enforcement only until identity (V173/ESA SSO); the shared sync token still returns full site state, so a determined user can still read PM content via the API - UI-level control; mobile PM details unaffected at V52; rehearsals are jsdom fixtures with stubbed child panels, live behavior is proven in production. Structural note: the details tab's only direct-write path (equipment installation flag) bypasses updateWorkRequest, so it is gated explicitly at the prop instead of relying on the choke-point guard.

## Section 206: IndexedDB site cache for the web portal (V157, mobile V52 unchanged)

The V155 incident on 02-ESOC exposed the browser's localStorage limit after cleanup. This section supersedes the localStorage backing requirement in Section 12.1 for portal site data and updates the web discard flow in Section 176. Supabase remains authoritative. The server payload, delta format, permission checks, mobile database and BIM cache stay unchanged.

- The portal uses the same idb library as the mobile app. The separate cafm-portal database stores a JSON snapshot per site in sites, together with the known revision or null, pending actor, dirty WR IDs and dirty fields. A read/write transaction also updates stamps for concurrency control. The provider captures the snapshot and metadata together, serializes writes per site and waits for transaction completion. A speculative import only reaches the cache after server confirmation.
- On first access to each site, the portal validates the previous V24 storage format (and earlier snapshot aliases), commits it and verifies a fresh read before retiring unchanged site-specific keys. The draft's own revision takes priority over a separately advanced baseline. Unscoped legacy keys remain available to other sites. Invalid or conflicting drafts remain recoverable without automatic submission. The portal leaves preferences, alert settings and WR watermarks in localStorage.
- A clean poll cannot overwrite another tab's pending draft. A returning reader checks whether the recovered draft changed before sending it. A confirmed discard clears only the selected site and changes its generation to prevent queued writers from repopulating it. Admin reloads remember the epoch in IndexedDB as well as localStorage. If IndexedDB is disabled, an explicit discard can be recorded in localStorage for the next successful open.
- Storage failure raises a warning while server sync continues. The page requests a browser close warning while a new edit lacks a durable copy. When a confirmed snapshot no longer fits, the portal can retire its exact acknowledged draft before retrying the clean copy. A subsequent healthy sync retries a failed write if no newer edit has replaced it.
- Administration > Sync Control > Local cache inspects saved sites on demand, scoped to one site or all sites in this browser. The total and ten largest fields per site use the UTF-8 size of the JSON. This excludes storage engine overhead and other browser data. The panel reports revision and pending status without exposing record contents.

Operational limits: IndexedDB is subject to browser quotas, eviction and private browsing restrictions. The portal still serializes a whole site. Pending edits that existed only in a V156 tab's memory cannot be recovered from storage. Let those tabs finish syncing before refreshing or rolling back. V156 cannot read drafts created in IndexedDB. No SQL, cloud deployment or production data access is required for the local tests.

Local verification on 21-12-2026 passed. From apps/web-portal, npm run test:cache passed 28/28 isolated storage tests and npm run test:cache:browser passed 15/15 in Chrome 159 and 15/15 in Edge 159 (BROWSER_PATH selects a specific executable). These exercise the real provider and IndexedDB with an isolated, simulated server, including a 6 MiB payload, interrupted migration, quota pressure, concurrent tabs, offline reload and reconnect, delayed confirmations, delta reads, 409 rebase, 422 discard, import rollback, administrator reload and diagnostics. The code health check, portal typecheck and cloud build passed with 32 static pages generated. No live verification on the affected devices has been performed.
