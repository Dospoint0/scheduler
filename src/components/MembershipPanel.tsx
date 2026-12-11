import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { DbConnection } from '@/module_bindings';

export interface MembershipStatus {
  active: boolean;
  remainingVoiceCredits: number;
}

interface Props {
  connection: DbConnection | null;
  membership: MembershipStatus | null;
  onChange: (status: MembershipStatus) => void;
}

export function MembershipPanel({ connection, membership, onChange }: Props) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function signIn() {
    if (!connection || !/^[a-f0-9]{64}$/i.test(code.trim()) || busy) return;
    setBusy(true);
    setError('');
    try {
      const valid = await connection.procedures.signInMembership({ code: code.trim() });
      setCode('');
      if (!valid) {
        setError('This member code is invalid or no longer active.');
        return;
      }
      onChange(await connection.procedures.getMembership({}));
    } catch {
      setCode('');
      setError('Could not sign in. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    if (!connection || busy) return;
    setBusy(true);
    setError('');
    try {
      await connection.reducers.signOutMembership({});
      onChange({ active: false, remainingVoiceCredits: 0 });
    } catch {
      setError('Could not sign out. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className='setup-card mb-4'>
      <summary className='cursor-pointer font-medium'>{membership?.active ? 'Membership active' : 'Already a member? Sign in'}</summary>
      <div className='mt-3 flex flex-col gap-3'>
        {membership?.active ? (
          <>
            <p className='text-sm text-muted-foreground'>
              {membership.remainingVoiceCredits} of 2 extended voice credits left this UTC month.
            </p>
            <Button className='self-start' variant='outline' size='sm' disabled={busy || !connection} onClick={() => { void signOut(); }}>
              Sign out on this browser
            </Button>
          </>
        ) : (
          <form className='flex flex-col items-start gap-2' onSubmit={event => { event.preventDefault(); void signIn(); }}>
            <p className='text-sm text-muted-foreground'>Membership is optional. Guests can still create and join meetings for free.</p>
            <label htmlFor='member-code' className='text-sm'>Member access code</label>
            <Input id='member-code' name='member-code' type='password' autoComplete='off' spellCheck={false} autoCapitalize='none'
              value={code} maxLength={64} onChange={event => setCode(event.target.value)} />
            <Button size='sm' type='submit' disabled={busy || !connection || !/^[a-f0-9]{64}$/i.test(code.trim())}>
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>
        )}
        {error && <p role='alert' className='text-sm text-destructive'>{error}</p>}
      </div>
    </details>
  );
}
