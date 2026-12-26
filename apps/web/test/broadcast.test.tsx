import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RaceControlBanner } from '../src/components/race-control-banner.tsx';
import { TeamRadioCard } from '../src/components/team-radio-card.tsx';

describe('RaceControlBanner', () => {
  it.each([
    ['yellow', 'Yellow flag'],
    ['waiting', 'Pit lane'],
    ['blocked', 'Black flag'],
  ] as const)('names the %s flag in words', (status, tag) => {
    render(<RaceControlBanner status={status} message="NIM & KAS" detail="auth/session.ts" />);

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent(tag);
    expect(banner).toHaveTextContent('RACE CONTROL');
    expect(banner).toHaveTextContent('NIM & KAS');
    expect(banner).toHaveTextContent('auth/session.ts');
  });
});

describe('TeamRadioCard', () => {
  it('shows who is talking to whom and what was said', () => {
    render(<TeamRadioCard from="NIM" to="KAS" quote="Hold your edit." />);

    expect(screen.getByRole('status')).toHaveTextContent('Team radio');
    expect(screen.getByRole('status')).toHaveTextContent('NIM → KAS');
    expect(screen.getByRole('status')).toHaveTextContent('“Hold your edit.”');
  });
});
