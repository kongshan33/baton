import { Registry } from '../agents/registry.js';
import { CERTIFICATION_CAPABILITY, resolveLauncher } from '../domain/integration.js';
import type { WizardRequirement } from '../domain/types.js';
import { routeFull, type FullRouteInput } from '../workflow/router.js';
import type { PreparationInput, Requirement } from './wizard-preparation.js';

// Only stat launchers and read the registry. The legacy discovery routine also
// invokes --version, so it must never run as a side effect of restoring a goal.
export function prepareRoles(
  input: PreparationInput,
  floor: 'L2' | 'L3',
  write: WizardRequirement['requiredFor'],
  add: Requirement,
) {
  const { store, project, jobs, completed, options } = input;
  const found = ['claude', 'codex'].filter((name) => !!resolveLauncher(name));
  const integrations = new Registry(store)
    .routingSnapshot((options.now ?? Date.now)())
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byId = new Map(integrations.map((i) => [i.id, i]));
  function qualified(
    phase: FullRouteInput['task']['phase'],
    author?: (typeof integrations)[number],
  ) {
    const task = {
      id: project.id,
      phase,
      minReviewerIndependence: floor,
      authors: author
        ? [
            {
              id: author.id,
              kind: author.kind,
              executable: author.executable ?? author.id,
              modelFamily: author.modelFamily,
            },
          ]
        : [],
    };
    // Capacity may defer a launch, but does not erase certification.
    return routeFull({ task, integrations })
      .candidates.filter((c) => c.rejected.every((rejection) => rejection === 'no_slot'))
      .map((c) => byId.get(c.id)!);
  }
  const developers = qualified('PLAN');
  const reviewers = qualified('REVIEW');
  const independent = developers.some((dev) => qualified('REVIEW', dev).length > 0);
  const certs = jobs.filter((j) => j.kind === 'certify');
  // Registering a new version can add declarations over earlier observations.
  // Past passes explain a change only. Registry remains the sole proof of eligibility.
  const priorPass = store.db.prepare(
    `SELECT 1 FROM capability_observations
     WHERE integration_id=? AND capability=? AND evidence_level='verified' AND result='pass'
       AND (harness_version<>? OR env_fingerprint<>?) LIMIT 1`,
  );
  function missing(kind: 'developer' | 'reviewer', label: string) {
    const capability = CERTIFICATION_CAPABILITY[kind];
    const candidates = integrations.filter((i) =>
      kind === 'reviewer' ? i.reviewerVerified : i.roleVerified,
    );
    if (
      integrations.some(
        (i) =>
          i.identityChanged ||
          (i.version &&
            i.fingerprint &&
            i.missing?.[kind]?.includes(capability) &&
            priorPass.get(i.id, capability, i.version, i.fingerprint)),
      )
    )
      add(kind, 'changed', 'fingerprint_changed', label + '版本或指纹已变化，请核对认证。', write);
    else if (candidates.some((i) => i.unavailable === 'auth_failed'))
      add(kind, 'unavailable', 'auth_failed', label + '登录失效，请重新登录。', write);
    else if (candidates.some((i) => i.quota === 'limited'))
      add(kind, 'unavailable', 'quota_limited', label + '额度暂不可用。', write);
    else if (candidates.some((i) => i.unavailable))
      add(kind, 'unavailable', 'integration_unavailable', label + '离线或尚未确认停写。', write);
    else if (certs.some((j) => j.state === 'queued' || j.state === 'running'))
      add(kind, 'preparing', 'certifying', label + '认证尚未完成。', write);
    else if (certs.some((j) => j.state === 'interrupted' || j.state === 'failed'))
      add(
        kind,
        'failed',
        'certification_failed',
        label + '认证失败或中断，重试需再次确认。',
        write,
      );
    else if (completed.includes('agents:skip'))
      add(kind, 'skipped', 'agents_skipped', '已跳过' + label + '认证。', write);
    else if (found.length || integrations.length)
      add(
        kind,
        'detected',
        'no_' + kind,
        (found.length ? '检测到 ' + found.join('、') + '。' : '') +
          '缺少合格' +
          label +
          '，认证会调用模型并消耗额度。',
        write,
      );
    else add(kind, 'unavailable', 'no_' + kind, '尚无已认证的' + label + '。', write);
  }

  if (developers.length)
    add('developer', 'ready', 'developer_verified', '已有通过认证的开发角色。', write);
  else missing('developer', '开发角色');
  if (!reviewers.length) missing('reviewer', '只读审查角色');
  else if (!write.length)
    add('reviewer', 'detected', 'offline_only', '已有只读审查认证，本次仅安排离线检查。');
  else if (independent)
    add(
      'reviewer',
      'ready',
      'independent_reviewer',
      '有可组成独立审查的认证角色，开工前仍须复核。',
      write,
    );
  else
    add(
      'reviewer',
      'unavailable',
      'no_independent_reviewer',
      '尚无符合独立性要求的开发与审查组合。',
      write,
    );
  if (write.length)
    add(
      'qa',
      qualified('AUTHOR_TESTS').length ? 'detected' : 'empty',
      'depends_on_draft',
      '是否需要独立编写测试由草稿风险决定。',
    );
  return [
    found,
    floor,
    integrations.map((i) => [
      i.id,
      i.kind,
      i.version,
      i.fingerprint,
      i.modelFamily,
      i.identityChanged,
      i.missing,
      i.roleVerified,
      i.reviewerVerified,
      i.qaVerified,
      i.unavailable,
      i.quota,
      i.quotaResetsAt,
    ]),
  ];
}
