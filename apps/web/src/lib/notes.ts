import { teamNotesSchema, type Note, type TeamNotes } from '@race-control/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';

export const notesKey = (teamId: string) => ['teams', teamId, 'notes'] as const;

/** Notes the team's agents left each other, and the files they claimed. The live channel adds to them; `poll` refreshes while it's down. */
export function useNotes(teamId: string, options: { poll?: boolean } = {}) {
  return useQuery({
    queryKey: notesKey(teamId),
    queryFn: () => api(`/teams/${teamId}/notes`, { schema: teamNotesSchema }),
    refetchInterval: options.poll ? 10_000 : false,
  });
}

/** Notes or claims still up: each goes by itself, a note after a day and a claim after two hours. */
export function current<T extends { expiresAt: string }>(items: T[], now: number): T[] {
  return items.filter((item) => Date.parse(item.expiresAt) > now);
}

export function addNote(old: TeamNotes | undefined, note: Note): TeamNotes | undefined {
  return old && { ...old, enabled: true, notes: [note, ...old.notes.filter((n) => n.id !== note.id)] };
}

export function useDeleteNote(teamId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (noteId: string) => api(`/teams/${teamId}/notes/${noteId}`, { method: 'DELETE' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: notesKey(teamId) }),
  });
}

export function useEndClaim(teamId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (claimId: string) => api(`/teams/${teamId}/claims/${claimId}`, { method: 'DELETE' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: notesKey(teamId) }),
  });
}

/** Turns notes and claims on or off for the whole team. Leads only. */
export function useSetNotes(teamId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => api(`/teams/${teamId}/notes`, { method: 'PATCH', body: { enabled } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: notesKey(teamId) }),
  });
}
