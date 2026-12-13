import type { AcceptanceVerify, DraftViewData, Invariant, Task } from '../types';
import { parsePlan, planFields, type ChangePlanInput } from './DraftChangePlan';

export type ManualEditPayload = Partial<
  Pick<
    Task,
    | 'title'
    | 'goal'
    | 'scope'
    | 'scopePaths'
    | 'acceptance'
    | 'riskLevel'
    | 'invariants'
    | 'acceptanceItems'
    | 'interfaceSignatures'
    | 'minReviewerIndependence'
    | 'authorTestsEnabled'
  >
> & { changePlan?: ChangePlanInput };

export const lines = (raw: string) =>
  raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

export function editorFields(draft: DraftViewData) {
  const { task } = draft;
  return {
    title: task.title ?? '',
    goal: task.goal,
    scope: task.scope,
    scopePaths: task.scopePaths?.join('\n') ?? '',
    acceptance: {
      text: task.acceptance.join('\n'),
      checks: task.acceptance.map(
        (_, index): AcceptanceVerify | null => draft.acceptanceItems[index]?.verify ?? null,
      ),
    },
    riskLevel: draft.riskLevel,
    invariants: draft.invariants
      .filter((inv) => inv.source === 'user')
      .map((inv) => inv.text)
      .join('\n'),
    interfaceSignatures: draft.interfaceSignatures.join('\n'),
    minReviewerIndependence: draft.minReviewerIndependence,
    authorTestsEnabled: Boolean(task.authorTestsEnabled),
    ...planFields(task.changePlan),
  };
}
export type EditorFields = ReturnType<typeof editorFields>;
export type Field = keyof EditorFields;

// AC IDs are positional. Preserve each matching behavior's verification when
// lines move, and use the former position only for an in-place text change.
export function updateAcceptance(prev: EditorFields['acceptance'], text: string) {
  const before = lines(prev.text),
    after = lines(text);
  const byText = new Map<string, number[]>();
  before.forEach((row, index) => {
    if (!byText.has(row)) byText.set(row, []);
    byText.get(row)!.push(index);
  });
  const matches = after.map((row) => byText.get(row)?.shift());
  const used = new Set(matches);
  const checks = matches.map((match, index) => {
    if (match !== undefined) return prev.checks[match];
    if (before.length === after.length && !used.has(index)) return prev.checks[index];
    return null;
  });
  return { text, checks };
}

function userInvariants(current: Invariant[], text: string): Invariant[] {
  const ids = new Set(current.map((i) => i.id));
  const rows = lines(text);
  // An edit to user declarations must never implicitly confirm a proposal.
  const kept = current.filter((i) => {
    if (i.source !== 'user') return true;
    const index = rows.indexOf(i.text);
    if (index < 0) return false;
    rows.splice(index, 1);
    return true;
  });
  let id = 1;
  for (const row of rows) {
    while (ids.has('INV-' + id)) id++;
    kept.push({ id: 'INV-' + id++, text: row, source: 'user', verifier: 'review' });
  }
  return kept;
}

// Compare the values that would be submitted. A whitespace-only edit must not
// change field provenance or invalidate an existing maintenance authorization.
function effective(fields: EditorFields, key: Field) {
  if (key === 'acceptance')
    return { text: lines(fields.acceptance.text), checks: fields.acceptance.checks };
  if (key === 'maintenance' || key === 'surfaces') return parsePlan(fields).plan[key];
  if (key === 'scopePaths' || key === 'interfaceSignatures' || key === 'invariants')
    return lines(fields[key]);
  const value = fields[key];
  return typeof value === 'string' ? value.trim() : value;
}

export function changedFields(before: EditorFields, after: EditorFields) {
  return (Object.keys(before) as Field[]).filter(
    (key) => JSON.stringify(effective(before, key)) !== JSON.stringify(effective(after, key)),
  );
}

export function editPatch(base: DraftViewData, values: EditorFields, changed: Field[]) {
  const patch: ManualEditPayload = {};
  for (const field of changed) {
    switch (field) {
      case 'title':
      case 'goal':
      case 'scope':
        patch[field] = values[field].trim();
        break;
      case 'scopePaths':
        patch.scopePaths = lines(values.scopePaths);
        // The RPC derives the description from paths when omitted. Keep an
        // existing human-written description intact unless it was edited too.
        if (
          values.scope.trim() &&
          (values.scope !== base.task.scopePaths?.join(', ') || !patch.scopePaths.length)
        )
          patch.scope = values.scope.trim();
        break;
      case 'acceptance': {
        const { text, checks } = values.acceptance;
        const criteria = lines(text);
        if (JSON.stringify(criteria) !== JSON.stringify(base.task.acceptance))
          patch.acceptance = criteria;
        if (checks.some(Boolean) || base.acceptanceItems.length) {
          if (!checks.every((check) => check !== null)) return null;
          patch.acceptanceItems = criteria.map((row, index) => {
            const verify = checks[index];
            return {
              id: 'AC-' + (index + 1),
              text: row,
              verify:
                verify.kind === 'acceptance_test' && verify.oracleFiles
                  ? { ...verify, oracleFiles: lines(verify.oracleFiles.join('\n')) }
                  : verify,
            };
          });
        }
        break;
      }
      case 'riskLevel':
        patch.riskLevel = values.riskLevel;
        break;
      case 'invariants':
        patch.invariants = userInvariants(base.invariants, values.invariants);
        break;
      case 'interfaceSignatures':
        patch.interfaceSignatures = lines(values.interfaceSignatures);
        break;
      case 'minReviewerIndependence':
        patch.minReviewerIndependence = values.minReviewerIndependence;
        break;
      case 'authorTestsEnabled':
        patch.authorTestsEnabled = values.riskLevel === 'high' && values.authorTestsEnabled;
        break;
      case 'maintenance':
      case 'surfaces':
        patch.changePlan = parsePlan(values).plan;
        break;
    }
  }
  return patch;
}
