import { redactIntegrationValues, scan } from './secrets.js';
import { Conflict, type Task } from './types.js';

type NamingInput = Pick<Task, 'title' | 'goal' | 'scopePaths' | 'workspaceName'>;

// Offline vocabulary for common development requests. Unrecognised text can still
// contribute English identifiers and component names from the approved scope.
const terms: Record<string, string> = {
  精简: 'simplify',
  简化: 'simplify',
  修复: 'fix',
  解决: 'fix',
  修正: 'fix',
  增加: 'add',
  新增: 'add',
  添加: 'add',
  支持: 'support',
  实现: 'implement',
  移除: 'remove',
  删除: 'remove',
  去掉: 'remove',
  隐藏: 'hide',
  显示: 'show',
  改进: 'improve',
  优化: 'optimize',
  调整: 'adjust',
  修改: 'update',
  更新: 'update',
  重构: 'refactor',
  重试: 'retry',
  恢复: 'restore',
  取消: 'cancel',
  重命名: 'rename',
  任务: 'task',
  汇报: 'report',
  报告: 'report',
  详情: 'details',
  进度: 'progress',
  命名: 'naming',
  工作树: 'worktree',
  工作区: 'workspace',
  分支: 'branch',
  引导: 'onboarding',
  向导: 'wizard',
  识别: 'detect',
  检测: 'detect',
  本机: 'local',
  工具: 'tools',
  安装: 'install',
  跳转: 'redirect',
  自动: 'auto',
  发现: 'discovery',
  账单: 'billing',
  订单: 'order',
  支付: 'payment',
  统计: 'statistics',
  舰队: 'fleet',
  链接: 'link',
  启用: 'enable',
  设计: 'design',
  停止: 'stop',
  执行: 'execution',
  记录: 'history',
  日志: 'logs',
  测试: 'tests',
  检查: 'checks',
  试跑: 'trial',
  超时: 'timeout',
  审查: 'review',
  撤销: 'revert',
  合并: 'merge',
  队列: 'queue',
  权限: 'permissions',
  验证: 'validation',
  认证: 'auth',
  沙箱: 'sandbox',
  缓存: 'cache',
  依赖: 'dependencies',
  构建: 'build',
  服务: 'service',
  启动: 'startup',
  登录: 'login',
  注册: 'signup',
  密码: 'password',
  账号: 'account',
  用户: 'user',
  搜索: 'search',
  筛选: 'filter',
  导出: 'export',
  导入: 'import',
  下载: 'download',
  上传: 'upload',
  文件: 'file',
  数据库: 'database',
  数据: 'data',
  接口: 'api',
  首页: 'home',
  今天: 'today',
  页面: 'page',
  列表: 'list',
  面板: 'panel',
  控制台: 'console',
  指挥台: 'console',
  导航: 'navigation',
  通知: 'notifications',
  界面: 'ui',
  样式: 'styles',
  图标: 'icon',
  动画: 'animation',
  按钮: 'button',
  布局: 'layout',
  卡片: 'card',
  聊天: 'chat',
  草稿: 'draft',
  设置: 'settings',
  配置: 'config',
  项目: 'project',
  文档: 'docs',
  哈希: 'hash',
  标题: 'title',
};
const chinese = new RegExp(
  Object.keys(terms)
    .sort((a, b) => b.length - a.length)
    .join('|'),
  'g',
);
const filler =
  /^(?:a|an|the|for|to|on|in|with|of|and|please|can|you|we|this|that|is|it|me|help|i|want|need)$/;
const verb =
  /^(?:add|fix|simplify|update|improve|optimize|adjust|implement|support|remove|hide|show|refactor|rename|retry|restore|cancel)$/;

function words(input: string) {
  if (!input || scan(input).length || redactIntegrationValues(input) !== input) return [];
  const tokens =
    input
      .normalize('NFKD')
      .replace(
        /https?:\/\/\S+|\S+@\S+|#[\da-f]{4}\b|\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|\b(?:t-)?[a-f0-9]{7,}\b/gi,
        ' ',
      )
      .replace(chinese, (term) => ' ' + terms[term] + ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]{2,})([A-Z][a-z])/g, '$1 $2')
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? [];
  return tokens.filter((word) => /^[a-z][a-z0-9]{1,22}$/.test(word) && !filler.test(word));
}

export function taskStem(task: NamingInput): string {
  if (task.workspaceName !== undefined) {
    if (
      !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(task.workspaceName) ||
      task.workspaceName.length > 64
    )
      throw new Conflict('invalid task workspace name');
    return task.workspaceName;
  }
  const parts = new Set<string>();
  for (const source of [task.title, task.goal]) {
    for (const clause of source?.slice(0, 512).split(/[，。！？,;!；\n]/) ?? []) {
      for (const word of words(clause)) parts.add(word);
      if (parts.size > 1) break;
    }
    if (parts.size > 1) break;
  }
  if (parts.size < 2) {
    for (const path of task.scopePaths ?? []) {
      const file = path.split('/').at(-1)?.split('.')[0];
      if (file) for (const word of words(file)) parts.add(word);
      if (parts.size > 1) break;
    }
  }
  const tokens = [...parts].slice(0, 6);
  if (tokens.length === 0) return 'project-change';
  if (tokens.length === 1) {
    if (verb.test(tokens[0])) tokens.push('project');
    else tokens.unshift('update');
  }
  while (tokens.join('-').length > 48) tokens.pop();
  return tokens.join('-');
}

export function taskBranch(task: Task): string | null {
  if (!task.workspace || task.linkedRepair) return null;
  if (!task.workspaceName) return 'baton/' + task.id; // Legacy detail identifier.
  return 'baton/' + taskStem(task);
}
