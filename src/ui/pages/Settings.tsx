import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon } from '../Icon';
import { getSetting, setSetting } from '../../services/context';
import {
  getBoothName,
  getLandscapeCartEnabled,
  isPinSet,
  setBoothName,
  setLandscapeCartEnabled,
  setPin
} from '../../services/system';
import { checkCapabilities, requestPersistence } from '../../db/storage-guard';
import { errorMessage, useApp } from '../../store';
import { ErrorBox, Field, Modal, SetPinFlow, Spinner, useAsync } from '../components';
import { OfflineSettings } from '../OfflineStatus';
import { formatBytes } from '../../domain/image';
import { useTheme, type ThemePreference } from '../../theme';
import { authorizeAdjustment, requiresAdjustmentPin } from '../../services/promotions';

const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' }
];

export default function SettingsPage() {
  const navigate = useNavigate();
  const diagnostics = useApp((s) => s.diagnostics);
  const showToast = useApp((s) => s.showToast);
  const [mode, setMode] = useState<'none' | 'new'>('none');
  const [error, setError] = useState<string | null>(null);
  const [layoutOverride, setLayoutOverride] = useState<boolean | null>(null);
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const layout = useAsync(getLandscapeCartEnabled, []);
  const storedBoothName = useAsync(getBoothName, []);
  const storedDeviceLabel = useAsync(() => getSetting('device.label'), []);
  const [boothNameInput, setBoothNameInput] = useState('');
  const [boothNameLoaded, setBoothNameLoaded] = useState(false);
  const [deviceLabelInput, setDeviceLabelInput] = useState('');
  const [deviceLabelLoaded, setDeviceLabelLoaded] = useState(false);
  const { preference, setPreference, lightPalette, setLightPalette, storageError } = useTheme();

  const pinSet = useAsync(() => isPinSet(), []);
  const adjustmentSecurity = useAsync(requiresAdjustmentPin, []);
  const [changingSecurity, setChangingSecurity] = useState(false);
  const [securityPin, setSecurityPin] = useState('');
  const [securityError, setSecurityError] = useState<string | null>(null);
  const [securityBusy, setSecurityBusy] = useState(false);
  const persisted = useAsync(() => requestPersistence(), []);
  const caps = useAsync(() => checkCapabilities(), []);

  useEffect(() => {
    if (!storedBoothName.loading && !boothNameLoaded) {
      setBoothNameInput(storedBoothName.data ?? '');
      setBoothNameLoaded(true);
    }
  }, [storedBoothName.loading, storedBoothName.data, boothNameLoaded]);

  useEffect(() => {
    if (!storedDeviceLabel.loading && !deviceLabelLoaded) {
      setDeviceLabelInput(storedDeviceLabel.data ?? '');
      setDeviceLabelLoaded(true);
    }
  }, [storedDeviceLabel.loading, storedDeviceLabel.data, deviceLabelLoaded]);

  return (
    <div className="page settings-page">
      {changingSecurity && (
        <Modal
          title="关闭调价时的密码验证？"
          onClose={
            securityBusy
              ? undefined
              : () => {
                  setChangingSecurity(false);
                  setSecurityPin('');
                  setSecurityError(null);
                }
          }
          actions={
            <>
              <button
                disabled={securityBusy}
                onClick={() => {
                  setChangingSecurity(false);
                  setSecurityPin('');
                  setSecurityError(null);
                }}
              >
                取消
              </button>
              <button
                className="primary"
                disabled={securityBusy}
                onClick={async () => {
                  setSecurityBusy(true);
                  setSecurityError(null);
                  try {
                    await authorizeAdjustment(securityPin);
                    await setSetting('security.adjustment_pin', '0');
                    setSecurityPin('');
                    setSecurityError(null);
                    setChangingSecurity(false);
                    adjustmentSecurity.reload();
                  } catch (e) {
                    setSecurityError(errorMessage(e));
                  } finally {
                    setSecurityBusy(false);
                  }
                }}
              >
                确认关闭
              </button>
            </>
          }
        >
          <p>关闭后，调价时无需再输密码。请输入后台密码确认。</p>
          <input
            type="password"
            aria-label="安全设置确认密码"
            inputMode="numeric"
            value={securityPin}
            onChange={(e) => setSecurityPin(e.target.value)}
          />
          <ErrorBox message={securityError} />
        </Modal>
      )}
      <div className="page-head"><h1>设置</h1></div>
      <div className="settings-layout">
        <nav className="settings-index" aria-label="设置分区">
          {([
            ['appearance', '外观', 'preview'],
            ['menu', '游客菜单', 'stall'],
            ['security', '安全与访问', 'lock'],
            ['offline', '离线和更新', 'refresh'],
            ['device', '本机数据', 'backup'],
            ['about', '关于', 'book'],
          ] as const).map(([id, title, icon]) => id === 'offline' && import.meta.env.DEV ? null :
            <button key={id} onClick={() => {
              const target = document.getElementById(id);
              target?.focus({ preventScroll: true });
              target?.scrollIntoView({ block: 'start' });
            }}><Icon name={icon} size={18} />{title}</button>
          )}
        </nav>
        <div className="settings-sections">

          <div className="card" id="appearance" tabIndex={-1}>
            <h2>外观</h2>
            <div className="theme-options" role="radiogroup" aria-label="外观模式">
              {THEME_OPTIONS.map((option) => (
                <label className={`theme-choice${preference === option.value ? ' selected' : ''}`} key={option.value}>
                  <input
                    type="radio"
                    name="theme"
                    value={option.value}
                    checked={preference === option.value}
                    onChange={() => setPreference(option.value)}
                  />
                  <span>
                    <strong>{option.label}</strong>
                  </span>
                </label>
              ))}
            </div>
            <h3 className="palette-heading">浅色配色</h3>
            <div className="theme-options light-theme-options" role="radiogroup" aria-label="浅色配色">
              {(['default', 'warm'] as const).map((palette) => (
                <label className={`theme-choice${lightPalette === palette ? ' selected' : ''}`} key={palette}>
                  <input
                    type="radio"
                    name="light-palette"
                    checked={lightPalette === palette}
                    onChange={() => setLightPalette(palette)}
                  />
                  <span className={`palette-swatch ${palette}`} aria-hidden="true" />
                  <span>
                    <strong>{palette === 'warm' ? '暖纸' : '清爽白'}</strong>
                    <span className="tiny muted">
                      {palette === 'warm' ? '米色背景，适合偏暖的灯光' : '白色背景，玫红点缀'}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <p className="small muted">菜单和后台共用配色，只保存在这个浏览器里。</p>
            {storageError ? (
              <p className="notice" role="status">
                浏览器无法保存配色，关掉窗口后需要重新选。
              </p>
            ) : null}
          </div>

          <div className="card" id="menu" tabIndex={-1}>
            <h2>游客菜单</h2>
            <div className="col" style={{ marginBottom: 14 }}>
              <Field label="菜单上的摊位或社团名（不填就显示展会名）">
                <div className="row tight">
                  <input
                    type="text"
                    style={{ flex: 1 }}
                    value={boothNameInput}
                    onChange={(e) => setBoothNameInput(e.target.value)}
                    placeholder="如猫猫印务局"
                  />
                  <button
                    type="button"
                    className="small"
                    onClick={async () => {
                      try {
                        await setBoothName(boothNameInput);
                        showToast(boothNameInput.trim() ? '已保存菜单名称' : '菜单已改用展会名');
                      } catch (e) {
                        showToast(errorMessage(e));
                      }
                    }}
                  >
                    保存
                  </button>
                </div>
              </Field>
            </div>

            {layout.loading ? (
              <Spinner label="读取布局设置…" />
            ) : (
              <label className="check">
                <input
                  type="checkbox"
                  role="switch"
                  checked={layoutOverride ?? layout.data ?? true}
                  disabled={layoutBusy || !!layout.error}
                  onChange={async (e) => {
                    const enabled = e.target.checked;
                    const previous = layoutOverride ?? layout.data ?? true;
                    setLayoutOverride(enabled);
                    setLayoutBusy(true);
                    setLayoutError(null);
                    try {
                      await setLandscapeCartEnabled(enabled);
                      showToast(enabled ? '横屏时购物车显示在右侧' : '已改为从底部打开购物车');
                    } catch (err) {
                      setLayoutOverride(previous);
                      setLayoutError(errorMessage(err));
                    } finally {
                      setLayoutBusy(false);
                    }
                  }}
                />
                <span>横屏时在右侧显示购物车</span>
              </label>
            )}
            <p className="small muted">
              竖屏或屏幕较窄时，仍从底部打开购物车。
            </p>
            <ErrorBox message={layoutError ?? layout.error} />
          </div>

          <div className="card" id="security" tabIndex={-1}>
            <h2>安全与访问</h2>
            <label className="check">
              <input
                type="checkbox"
                role="switch"
                checked={adjustmentSecurity.data ?? true}
                disabled={adjustmentSecurity.loading || !!adjustmentSecurity.error}
                onChange={async (e) => {
                  if (!e.target.checked) {
                    setSecurityPin('');
                    setSecurityError(null);
                    setChangingSecurity(true);
                  } else {
                    try {
                      await setSetting('security.adjustment_pin', '1');
                      adjustmentSecurity.reload();
                    } catch (e) {
                      setError(errorMessage(e));
                    }
                  }
                }}
              />
              调价时再次输入后台密码
            </label>
            <p className="tiny muted">
              每次调价都会留下记录。连续输错 5 次密码，需等 1 分钟再试。
            </p>
            <p className="small muted">
              后台密码忘记后无法找回。
            </p>
            {pinSet.loading ? (
              <Spinner label="读取…" />
            ) : mode === 'none' ? (
              <div className="col">
                <div className="row">
                  <button onClick={() => setMode('new')}>
                    {pinSet.data ? '修改后台密码' : '设置后台密码'}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <ErrorBox message={error} />
                <SetPinFlow
                  firstHint="输入新的 4 到 8 位数字"
                  onCancel={() => {
                    setError(null);
                    setMode('none');
                  }}
                  onSubmit={async (pin) => {
                    try {
                      await setPin(pin);
                      setError(null);
                      setMode('none');
                      pinSet.reload();
                      showToast('密码已修改，下次解锁请用新密码');
                    } catch (e) {
                      setError(errorMessage(e));
                    }
                  }}
                />
              </>
            )}
          </div>

          <OfflineSettings />
          <div className="card" id="device" tabIndex={-1}>
            <div className="section-heading"><h2>本机数据</h2>
              <button className="small" onClick={() => navigate('/staff/backup')}>备份与恢复<Icon name="next" size={16} /></button>
            </div>
            <p className="small muted">
              {persisted.loading ? '正在检查保存设置…' : persisted.data?.granted
                ? '已开启长期保存。清除网站数据或卸载浏览器前，请先导出备份。'
                : '设备空间不足时，浏览器可能清理本机数据。请定期到「备份与恢复」导出备份。'}
            </p>
            {persisted.data?.usageBytes != null && <p className="small">
              已用 {formatBytes(persisted.data.usageBytes)}
              {persisted.data.quotaBytes != null && `，最多可用 ${formatBytes(persisted.data.quotaBytes)}`}
            </p>}
            <details>
              <summary>查看技术详情</summary>
              <dl className="kv">
                <dt>OPFS</dt>
                <dd>{caps.data?.opfs ?? diagnostics.capabilities?.opfs ? '可用' : '不可用'}</dd>
                <dt>跨源隔离</dt>
                <dd>{caps.data?.crossOriginIsolated ?? diagnostics.capabilities?.crossOriginIsolated ? '已启用' : '未启用'}</dd>
              </dl>
              {(caps.data?.details?.length ?? 0) > 0 ? (
                <div className="notice">
                  {(caps.data?.details ?? []).map((d) => (
                    <div key={d}>{d}</div>
                  ))}
                </div>
              ) : null}
            </details>
          </div>

          <div className="card" id="about" tabIndex={-1}>
            <h2>关于</h2>
            <p className="small muted">
              Doujin POS 是给同人摊位用的电子菜单和收银工具，支持人民币和日元。
            </p>
            <Field label="设备备注（选填）">
              <input
                value={deviceLabelInput}
                onChange={(e) => setDeviceLabelInput(e.target.value)}
                placeholder="如摊位左侧平板"
                onBlur={async () => {
                  try {
                    await setSetting('device.label', deviceLabelInput.trim());
                  } catch (err) {
                    showToast(errorMessage(err));
                  }
                }}
              />
            </Field>
          </div>
        </div>
      </div>
    </div>
  );
}
