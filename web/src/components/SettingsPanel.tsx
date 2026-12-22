import { useRef, useState, type ChangeEvent } from 'react';
import { ApiClient, Unauthorized } from '../api/ApiClient.ts';
import { permissionLevelSchema, permissionSchema, type PermissionLevel } from '../api/schemas.ts';

type Props = {
  api: ApiClient;
  initialLevel: PermissionLevel | null;
  onNotice: (text: string) => void;
  onSuccess: (text: string) => void;
  onClearNotice: () => void;
};

const ALLOW_ALL_WARNING = '결제와 삭제도 묻지 않고 진행합니다. 속임수가 있는 페이지를 만나면 위험할 수 있어요.';

export function SettingsPanel({ api, initialLevel, onNotice, onSuccess, onClearNotice }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [saved, setSaved] = useState(initialLevel);
  const [shown, setShown] = useState(initialLevel);
  const [warning, setWarning] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  function closeAndShow(show: (text: string) => void, text: string) {
    panelRef.current?.hidePopover();
    show(text);
  }

  async function savePermission(level: PermissionLevel) {
    let next = saved;
    try {
      const result = await api.call('PUT', '/me/permission', { level });
      if (!result.ok) {
        throw new Error(ApiClient.errorText(result, '권한을 바꾸지 못했어요.'));
      }
      const parsed = permissionLevelSchema.safeParse(ApiClient.parse(result, permissionSchema)?.permissionLevel);
      next = parsed.success ? parsed.data : null;
      setSaved(next);
      onClearNotice();
    } catch (error) {
      if (error instanceof Unauthorized) {
        return;
      }
      closeAndShow(onNotice, error instanceof Error && error.message ? error.message : '서버에 연결할 수 없어요.');
    }
    setShown(next);
  }

  function choose(event: ChangeEvent<HTMLSelectElement>) {
    const parsed = permissionLevelSchema.safeParse(event.target.value);
    if (!parsed.success) {
      return;
    }
    if (parsed.data === 'allow_all') {
      setWarning(true);
      return;
    }
    setWarning(false);
    setShown(parsed.data);
    void savePermission(parsed.data);
  }

  function confirmAllowAll() {
    setWarning(false);
    setShown('allow_all');
    void savePermission('allow_all');
  }

  async function deleteLogins() {
    setConfirmingDelete(false);
    try {
      const result = await api.call('DELETE', '/me/logins');
      if (result.status === 409) {
        closeAndShow(onNotice, '작업이 진행 중이라 지울 수 없어요. 끝난 뒤에 다시 눌러 주세요.');
      } else if (!result.ok) {
        closeAndShow(onNotice, ApiClient.errorText(result, '삭제하지 못했어요.'));
      } else {
        closeAndShow(onSuccess, '저장된 로그인 정보를 지웠어요. 각 사이트에 로그인된 세션은 그대로 유효해요.');
      }
    } catch (error) {
      if (!(error instanceof Unauthorized)) {
        closeAndShow(onNotice, '서버에 연결할 수 없어요.');
      }
    }
  }

  return (
    <>
      <button type="button" className="ghost settings-button" popoverTarget="settings-panel">
        설정
      </button>
      <div id="settings-panel" ref={panelRef} className="settings-panel" popover="auto">
        <div className="field">
          <label htmlFor="permission">권한</label>
          <select id="permission" value={shown ?? 'ask_every_time'} onChange={choose}>
            <option value="ask_every_time">매번 물어보기</option>
            <option value="ask_before_changes">바꾸는 일만 물어보기</option>
            <option value="allow_all">묻지 않고 진행하기</option>
          </select>
        </div>
        {warning && (
          <div id="allow-all-warning" className="warning">
            <p id="allow-all-text">{ALLOW_ALL_WARNING}</p>
            <div className="row">
              <button id="allow-all-confirm" type="button" className="danger" onClick={confirmAllowAll}>
                그래도 진행
              </button>
              <button id="allow-all-cancel" type="button" className="ghost" onClick={() => setWarning(false)}>
                취소
              </button>
            </div>
          </div>
        )}
        <div className="field">
          <p className="hint">
            각 사이트에 로그인된 세션은 그대로 유효해요. 이 서비스에 저장된 로그인 정보만 지워져요.
          </p>
          <button id="delete-logins" type="button" className="ghost" onClick={() => setConfirmingDelete(true)}>
            저장된 로그인 삭제
          </button>
          {confirmingDelete && (
            <div id="delete-confirm" className="row">
              <button id="delete-yes" type="button" className="danger" onClick={() => void deleteLogins()}>
                삭제하기
              </button>
              <button id="delete-no" type="button" className="ghost" onClick={() => setConfirmingDelete(false)}>
                취소
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
