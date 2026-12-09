import { useEffect, useState, type ReactNode } from 'react';
import { cloudRequest, setCloudUser, linkAccess, type CloudUser } from '../lib/warehouseCloud';

export function CloudAccess({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<CloudUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    cloudRequest('/api/session').then(result => {
      if (active) {
        setCloudUser(result.user);
        setUser(result.user);
      }
    }).catch(error => {
      if (active && !String(error).includes('请先登录')) setError(String(error.message ?? error));
    }).finally(() => {
      if (active) setLoading(false);
    });
    const signedOut = () => { setUser(null); };
    window.addEventListener('warehouse-signout', signedOut);
    return () => { active = false; window.removeEventListener('warehouse-signout', signedOut); };
  }, []);

  if (loading) return <main className="order-access"><p role="status">正在连接共享订单…</p></main>;
  if (user) return <>{children}</>;

  return <main className="order-access"><section>
    <h1>订单工作台</h1>
    {linkAccess ? <>
      <p>{error || '请打开团队的共享订单链接。'}</p>
      {window.location.pathname.startsWith('/open/') && <button type="button" onClick={() => window.location.reload()}>重试</button>}
    </> : <>
      {error && <p role="alert">{error}</p>}
      <form onSubmit={async event => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(event.currentTarget));
        setBusy(true);
        setError('');
        try {
          const result = await cloudRequest('/api/login', data);
          setCloudUser(result.user);
          setUser(result.user);
        } catch (error) {
          setError(error instanceof Error ? error.message : String(error));
        } finally {
          setBusy(false);
        }
      }}>
        <label>账号<input name="username" required autoCapitalize="none" autoComplete="username" /></label>
        <label>密码<input name="password" required type="password" autoComplete="current-password" /></label>
        <button type="submit" disabled={busy}>{busy ? '连接中…' : '登录'}</button>
      </form>
    </>}
  </section></main>;
}
