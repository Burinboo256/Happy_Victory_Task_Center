'use client';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { careLabels, eventKinds, leadDays, type EventKind } from '@/domain/customer-care';
import { spacePath } from '@/domain/space-link';

type Settings = { enabled: boolean; time: string; kinds: EventKind[]; ready: boolean };
type Props = {
  space: string;
  csrf: string;
  writable: boolean;
  request: <T>(url: string, options?: RequestInit) => Promise<T>;
};
const api = '/api/customer-care/reminders';
export function CareReminderSettings({ space, csrf, writable, request }: Props) {
  const [settings, setSettings] = useState<Settings | null>(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  async function load() {
    setBusy(true);
    setMessage('');
    try {
      setSettings(await request<Settings>(api));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'โหลดเวลาแจ้งเตือนไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!settings || busy) return;
    setBusy(true);
    setMessage('');
    try {
      await request(api, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({
          enabled: settings.enabled,
          time: settings.time,
          kinds: settings.kinds,
        }),
      });
      setMessage(settings.enabled ? 'บันทึกเวลาแจ้งเตือนแล้ว' : 'ปิดแจ้งเตือนคิวดูแลลูกค้าแล้ว');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'บันทึกเวลาไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !busy && !settings) void load();
      }}
    >
      <summary>ตั้งเวลาแจ้งเตือนกรมธรรม์ของฉัน</summary>
      {settings && (
        <form className="task-form compact" onSubmit={save}>
          <fieldset disabled={busy || !writable}>
            <label className="check-label">
              <input
                type="checkbox"
                checked={settings.enabled}
                onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })}
              />
              รับ Web Push สรุปคิวทุกวัน
            </label>
            {!settings.ready && (
              <p>
                เปิด Web Push บนอุปกรณ์ที่จะใช้รับข้อความก่อน{' '}
                <Link href={spacePath(space, '/notifications')}>ตั้งค่าแจ้งเตือน</Link>
              </p>
            )}
            {settings.enabled && (
              <>
                <label>
                  เวลาแจ้งเตือน (เวลาไทย)
                  <input
                    type="time"
                    required
                    value={settings.time}
                    onChange={(e) => setSettings({ ...settings, time: e.target.value })}
                  />
                </label>
                <fieldset>
                  <legend>กลุ่มที่ต้องการติดตาม</legend>
                  {eventKinds.map((kind) => (
                    <label className="check-label" key={kind}>
                      <input
                        type="checkbox"
                        checked={settings.kinds.includes(kind)}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            kinds: e.target.checked
                              ? [...settings.kinds, kind]
                              : settings.kinds.filter((k) => k !== kind),
                          })
                        }
                      />
                      {careLabels[kind]} ·{' '}
                      {leadDays[kind] === 0 ? 'ตั้งแต่วันนัด' : 'ล่วงหน้า ' + leadDays[kind] + ' วัน'}
                    </label>
                  ))}
                </fieldset>
                <p>รวมรายการที่ยังไม่ได้บันทึกผลเป็นข้อความเดียวต่อวัน หากเลื่อนนัด จะเริ่มเตือนอีกครั้งในวันนัดใหม่</p>
              </>
            )}
            <button
              type="submit"
              className="btn"
              disabled={settings.enabled && (!settings.ready || !settings.kinds.length)}
            >
              บันทึกการแจ้งเตือน
            </button>
          </fieldset>
        </form>
      )}
      {message && <p role="status">{message}</p>}
      {!settings && !busy && message && (
        <button type="button" onClick={() => void load()}>
          โหลดอีกครั้ง
        </button>
      )}
    </details>
  );
}
