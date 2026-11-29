import type { SiteRoleAssignment } from "@cafm/shared-schema";
import type { LJRole } from "@cafm/shared-schema";
import { TEXT_OPERATORS } from "./equipment-filters";
import type { FieldFilterRow, FilterCondition, FilterOperator } from "./equipment-filters";

// V82 (Section 132): shared filter engine for the site role assignments
// (Trades: Main & Deputy). Pure logic, no React, mirroring the V70 equipment
// filter engine (lib/equipment-filters.ts): a quick search box, per-field
// "contains" rows and the advanced AND/OR condition list, which combine
// with their own per-row connector (rows evaluate top to bottom). All
// assignment fields are text, so every field offers the text operators.

export const ROLE_NAMES: Record<LJRole, string> = {
  ESA_TM: "ESA Trade Manager",
  TRADE_TM: "Trade Manager",
  ESA_CCM: "ESA Cost Centre Manager",
  TRADE_CM: "Trade Contract Manager",
  ESA_TO: "ESA Technical Officer",
  ESA_LJM: "ESA Long Job Manager",
  ESA_DO: "Draftsman",
  ESA_IM: "CIFM Inventory Admin",
  ESA_LONG_JOB: "ESA Long Job",
  TRADE_LONG_JOB: "Trade Long Job",
};

export interface AssignmentFilterField {
  id: string;
  label: string;
  value: (assignment: SiteRoleAssignment) => string | undefined;
}

export const ASSIGNMENT_FILTER_FIELDS: AssignmentFilterField[] = [
  { id: "PersonName", label: "Person", value: (assignment) => assignment.PersonName },
  { id: "SiteId", label: "Site", value: (assignment) => assignment.SiteId },
  { id: "RoleName", label: "Role", value: (assignment) => ROLE_NAMES[assignment.RoleCode] },
  { id: "RoleCode", label: "Role code", value: (assignment) => assignment.RoleCode },
  { id: "Trade", label: "Trade", value: (assignment) => assignment.Trade },
  { id: "AssignmentLevel", label: "Assignment level", value: (assignment) => assignment.AssignmentLevel },
  { id: "ReceiveNotifications", label: "Receives notifications", value: (assignment) => assignment.ReceiveNotifications ? "Yes" : "No" },
  { id: "AssignmentId", label: "Assignment ID", value: (assignment) => assignment.AssignmentId },
];

const FIELD_BY_ID = new Map(ASSIGNMENT_FILTER_FIELDS.map((field) => [field.id, field]));

export function findAssignmentFilterField(fieldId: string): AssignmentFilterField | undefined {
  return FIELD_BY_ID.get(fieldId);
}

export function operatorsForAssignmentField(field: AssignmentFilterField | undefined) {
  // Every assignment field is text, so the text operator list always applies.
  return field ? TEXT_OPERATORS : [];
}

// Quick-search fields: everything a user might type when looking for a person.
const QUICK_SEARCH_FIELDS: ((assignment: SiteRoleAssignment) => string | undefined)[] = [
  (assignment) => assignment.PersonName,
  (assignment) => assignment.SiteId,
  (assignment) => assignment.Trade,
  (assignment) => assignment.RoleCode,
  (assignment) => ROLE_NAMES[assignment.RoleCode],
  (assignment) => assignment.AssignmentLevel,
];

function isEmptyValue(value: string | undefined) {
  return value === undefined || value === null || value === "";
}

function evaluateText(assignment: SiteRoleAssignment, field: AssignmentFilterField, operator: FilterOperator, raw: string): boolean {
  const actual = String(field.value(assignment) ?? "").toLowerCase();
  const wanted = raw.trim().toLowerCase();
  switch (operator) {
    case "contains": return !!wanted && actual.includes(wanted);
    case "notContains": return !wanted || !actual.includes(wanted);
    case "equals": return !!wanted && actual === wanted;
    case "notEquals": return !wanted || actual !== wanted;
    case "startsWith": return !!wanted && actual.startsWith(wanted);
    case "endsWith": return !!wanted && actual.endsWith(wanted);
    default: return true;
  }
}

export function evaluateAssignmentCondition(assignment: SiteRoleAssignment, condition: FilterCondition): boolean {
  const field = FIELD_BY_ID.get(condition.fieldId);
  if (!field) return true;
  if (condition.operator === "isEmpty") return isEmptyValue(field.value(assignment));
  if (condition.operator === "isNotEmpty") return !isEmptyValue(field.value(assignment));
  if (!condition.value.trim()) return true; // incomplete rows never filter
  return evaluateText(assignment, field, condition.operator, condition.value);
}

// Top to bottom: ((row1 c row2) c row3) ... where c is each row's connector.
export function evaluateAssignmentAdvanced(assignment: SiteRoleAssignment, conditions: FilterCondition[]): boolean {
  let result: boolean | null = null;
  for (const condition of conditions) {
    const outcome = evaluateAssignmentCondition(assignment, condition);
    result = result === null ? outcome : condition.connector === "or" ? result || outcome : result && outcome;
  }
  return result ?? true;
}

export interface AssignmentMatcherInput {
  query: string;
  fieldFilters: FieldFilterRow[];
  conditions: FilterCondition[];
}

export function buildAssignmentMatcher(input: AssignmentMatcherInput): (assignment: SiteRoleAssignment) => boolean {
  const query = input.query.trim().toLowerCase();
  return (assignment: SiteRoleAssignment) => {
    if (query && !QUICK_SEARCH_FIELDS.some((accessor) => String(accessor(assignment) ?? "").toLowerCase().includes(query))) return false;
    for (const row of input.fieldFilters) {
      const wanted = row.value.trim().toLowerCase();
      if (!wanted) continue;
      const field = FIELD_BY_ID.get(row.fieldId);
      if (!field) continue;
      if (!String(field.value(assignment) ?? "").toLowerCase().includes(wanted)) return false;
    }
    return evaluateAssignmentAdvanced(assignment, input.conditions);
  };
}
