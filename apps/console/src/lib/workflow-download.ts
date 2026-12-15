import type { graph } from './workflow-template.ts';

export function downloadWorkflow(flow: ReturnType<typeof graph>['flow'], name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(flow, null, 2)], { type: 'application/json' }));
  link.download = 'trimtab-' + name + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}
