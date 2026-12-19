// Crew identities from js/data/crew.json: the lead rescuer (orange helmet stripe) and the fifteen survey divers.

import crewData from '../data/crew.json';

export type Build = 'a' | 'b' | 'c';

export interface CrewLook {
  id: string;
  build: Build;
  skin: string;
  hair: string;
  hairStyle: 'short' | 'bun' | 'crop' | 'tied';
  helmet: string;
  marking: string;
  pattern: 'stripe' | 'band' | 'dots' | 'chevron';
  accent: string;
  pack: string;
}

const data = crewData as unknown as { operator: Omit<CrewLook, 'id'> & { id: string }; divers: Record<string, Omit<CrewLook, 'id'>> };

export const OPERATOR_ID = 'op';

export function crewLook(id: string): CrewLook {
  if (id === OPERATOR_ID) return { ...data.operator, id } as CrewLook;
  const d = data.divers[id];
  if (!d) throw new Error(`no crew look for ${id}`);
  return { ...d, id } as CrewLook;
}

export function allDiverIds(): string[] {
  return Object.keys(data.divers);
}
