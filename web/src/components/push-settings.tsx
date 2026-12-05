'use client';
import { useState, useEffect, useCallback } from 'react';
import type { Bootstrap } from '@/domain/model';

type Settings = {
  available: boolean;
  publicKey: string;
  channel: 'line' | 'push';
  registered: boolean;
  approved: boolean;
  recipients: string[];
};
export function PushSettings({
  data,
  request,
}: {
  data: Bootstrap;
  request: (url: string, opts?: RequestInit) => Promise<unknown>;
}) {
  const [settings, setSettings] = useState<Settings | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const load = useCallback(async () => {
    setSettings((await request('/api/push')) as Settings);
  }, [request]);
  useEffect(() => {
    void load().catch(() => setMessage('โหลดการตั้งค่าไม่สำเร็จ'));
  }, [load]);
  async function post(payload: Record<string, unknown>) {
    await request('/api/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': data.csrfToken },
      body: JSON.stringify(payload),
    });
  }
  async function act(work: () => Promise<void>, success: string) {
    setBusy(true);
    setMessage('');
    try {
      await work();
      await load();
      setMessage(success);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'ยังบันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }
  async function enable() {
    if (!settings) return;
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('ยังไม่ได้อนุญาตแจ้งเตือน ช่องทางเดิมยังใช้ได้');
    await navigator.serviceWorker.register('/push-sw.js');
    const reg = await navigator.serviceWorker.ready;
    const bytes = Uint8Array.from(
      atob(settings.publicKey.replace(/-/g, '+').replace(/_/g, '/') + '='),
      (s) => s.charCodeAt(0),
    );
    const sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes }));
    await post({ action: 'subscribe', subscription: sub.toJSON() });
  }
  const supported =
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window;
  return (
    <section>
      <h2>ช่องทางรับแจ้งเตือนงาน</h2>
      {settings?.available && (
        <fieldset disabled={busy}>
          {data.user.role === 'Admin' ? (
            <>
              <legend>เลือกเลขาที่รับงานใหม่ผ่าน Web Push</legend>
              {data.users
                .filter((u) => u.active && u.role === 'Secretary')
                .map((u) => (
                  <label className="check-label" key={u.id}>
                    <input
                      type="checkbox"
                      checked={settings.recipients.includes(u.id)}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        void act(
                          () => post({ action: 'recipient', id: u.id, enabled }),
                          'บันทึกผู้รับแล้ว',
                        );
                      }}
                    />
                    {u.name}
                  </label>
                ))}
            </>
          ) : (
            <>
              <legend>
                {data.user.role === 'Agent' ? 'แจ้งเมื่องานของฉันเสร็จสิ้น' : 'แจ้งเมื่อมีงานใหม่ใน Space นี้'}
              </legend>
              <p>
                ช่องทางที่เลือก · <strong>{settings.channel === 'line' ? 'LINE' : 'Web Push'}</strong>
              </p>
              <p>
                {!supported
                  ? 'บน iPhone หรือ iPad ให้เพิ่มเว็บไปยังหน้าจอโฮม แล้วเปิดผ่านไอคอนเพื่ออนุญาตแจ้งเตือน'
                  : settings.registered && Notification.permission === 'granted'
                    ? 'อุปกรณ์นี้ลงทะเบียนแล้ว'
                    : Notification.permission === 'denied'
                      ? 'เครื่องนี้ปิดสิทธิ์แจ้งเตือน เปิดสิทธิ์ในเบราว์เซอร์หรือเลือก LINE'
                      : 'ยังไม่เปิด Web Push บนเครื่องนี้'}
              </p>
              {data.user.role === 'Secretary' && !settings.approved && (
                <p>รอ Admin เลือกคุณเป็นผู้รับงานใหม่ผ่าน Web Push ใน Space นี้</p>
              )}
              <div className="form-actions">
                <button
                  className="btn"
                  type="button"
                  disabled={
                    !supported ||
                    (settings.registered &&
                      settings.channel === 'push' &&
                      Notification.permission === 'granted')
                  }
                  onClick={() => void act(enable, 'เปิดรับผ่าน Web Push แล้ว')}
                >
                  {settings.channel === 'line'
                    ? 'เปิด Web Push บนเครื่องนี้และเปลี่ยนจาก LINE'
                    : 'เปิด Web Push บนเครื่องนี้'}
                </button>
                {settings.registered && (
                  <button
                    className="btn"
                    type="button"
                    onClick={() =>
                      void act(
                        () => post({ action: 'disableDevice' }),
                        'ปิดรับบนเครื่องนี้สำหรับ Space นี้แล้ว',
                      )
                    }
                  >
                    ปิดรับบนเครื่องนี้
                  </button>
                )}
                {settings.registered && settings.channel === 'push' && (
                  <button
                    className="btn"
                    type="button"
                    onClick={() =>
                      void act(() => post({ action: 'test' }), 'ส่งข้อความทดสอบไปยังอุปกรณ์แล้ว')
                    }
                  >
                    ทดสอบ Web Push
                  </button>
                )}
                {settings.channel !== 'line' && (
                  <button
                    className="btn"
                    type="button"
                    onClick={() =>
                      void act(() => post({ action: 'line' }), 'เปลี่ยนไปรับผ่าน LINE แล้ว')
                    }
                  >
                    เลือกรับผ่าน LINE
                  </button>
                )}
              </div>
            </>
          )}
        </fieldset>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
