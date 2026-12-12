import type { AuditStatus } from '@trimtab/core';
import { createContext, useContext } from 'react';
import type { Resource } from './resource.ts';

export const AuditContext = createContext<Resource<AuditStatus> | null>(null);

export function useAuditStatus() {
  const resource = useContext(AuditContext);
  if (!resource) throw new Error('Missing audit status provider');
  return resource;
}
