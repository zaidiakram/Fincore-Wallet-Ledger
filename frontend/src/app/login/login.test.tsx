import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatusBadge } from '@/components/StatusBadge';
import { SessionProvider } from '@/lib/session';
import LoginPage from './page';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

function reply(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}

afterEach(() => vi.unstubAllGlobals());

describe('login page', () => {
  it('shows the safe error from the API when the password is wrong', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' }, requestId: 'abcdef12-0000' })));
    render(<SessionProvider><LoginPage /></SessionProvider>);

    await userEvent.type(screen.getByLabelText('Email'), 'a@b.test');
    await userEvent.type(screen.getByLabelText('Password'), 'wrong-password');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid email or password');
  });

  it('moves to the code step and shows the simulated MFA code in test mode', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply(200, { data: { challengeId: 'c1', devCode: '123456' }, requestId: 'r1' })));
    render(<SessionProvider><LoginPage /></SessionProvider>);

    await userEvent.type(screen.getByLabelText('Email'), 'a@b.test');
    await userEvent.type(screen.getByLabelText('Password'), 'right-password');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText('123456')).toBeInTheDocument();
    expect(screen.getByLabelText('Code')).toBeInTheDocument();
  });

  it('a backend that cannot be reached gives a clear message, not a crash', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
    render(<SessionProvider><LoginPage /></SessionProvider>);

    await userEvent.type(screen.getByLabelText('Email'), 'a@b.test');
    await userEvent.type(screen.getByLabelText('Password'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach the FinCore API');
  });
});

describe('StatusBadge', () => {
  it('shows the state as text, not only as a colour', () => {
    render(<StatusBadge status="reversed" />);
    expect(screen.getByText('reversed')).toBeInTheDocument();
  });
});