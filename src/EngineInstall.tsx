import { useState } from 'react';
type Row = Record<string, any>;
type MusicEngine = 'yue2' | 'ace';
const ENGINE_NAMES: Record<MusicEngine, string> = { yue2: 'YuE2', ace: 'ACE Music V1 Flash' };
const running = (job?: Row) => !!job && ['queued', 'running'].includes(job.status);

// The music engine this PC already uses; '' on a PC without one, where the user chooses first.
export function engineInUse(settings: Row, engines: Row[]): MusicEngine | '' {
  if (settings?.engineSelection?.music === 'ace-music') return 'ace';
  if (yue2Installed(settings, engines)) return 'yue2';
  return engines.some(engine => engine.engineId === 'ace-music' && engine.installed) ? 'ace' : '';
}
export const yue2Installed = (settings: Row, engines: Row[]) => !!(settings?.installedModelId || settings?.backbonePath) || engines.some(engine => engine.id === 'music' && !engine.optional && engine.available);

// The space this install still needs: what will be downloaded, and what is reused.
const spaceShort = (disk?: Row) => !disk ? '' : !disk.checked ? ' · 저장 공간 확인 중' : disk.requiredGB ? ` · 저장 공간 약 ${disk.requiredGB} GB 필요` : '';
function SpaceNote({ disk, free }: { disk?: Row; free?: string }) {
  if (!disk) return null;
  if (!disk.checked) return <p className="install-space">이미 설치된 구성을 확인하고 있습니다…</p>;
  if (!disk.requiredGB) return <p className="install-space"><strong>추가 저장 공간 없음</strong> 필요한 구성이 모두 이 PC에 있습니다.</p>;
  return <p className="install-space"><strong>필요 저장 공간 약 {disk.requiredGB} GB</strong>{free ? ` (남은 공간 ${free})` : ''}<br />새로 설치: {disk.items.map((item: Row) => `${item.label} ${item.gb} GB`).join(' · ')}{disk.present.length ? <><br />이미 있음: {disk.present.join(' · ')}</> : null}</p>;
}

/** 음악 엔진 설치: 1. the user picks the engine, 2. the configuration that fits this PC is offered for that engine. */
export function EngineInstall({ settings, system, engines, options, installedEngines, recommendation, ace, jobs, draft, setDraft, busy, rescan, autoInstall, install, installAce, nativeUpdate, updateNative }: { nativeUpdate?: Row | null; updateNative: () => void; settings: Row; system?: Row; engines: Row[]; options: Row[]; installedEngines: Row[]; recommendation?: Row; ace?: Row; jobs: Row[]; draft: Row; setDraft: (value: Row) => void; busy: string; rescan: () => void; autoInstall: () => void; install: (id: string) => void; installAce: () => void }) {
  const [picked, setPicked] = useState<MusicEngine | ''>('');
  const [selectedModelId, setSelectedModelId] = useState('');
  const aceJob = jobs.find(job => job.type === 'aceInstall' && running(job)), yueJob = jobs.find(job => job.type === 'install' && running(job)), updateJob = jobs.find(job => job.type === 'nativeUpdate' && running(job));
  const used = engineInUse(settings, engines), hasYue2 = yue2Installed(settings, engines);
  // The engine 설정 저장 will put to use (the draft); the cards and 사용할 엔진 below both change it.
  const chosen = engineInUse({ ...settings, engineSelection: draft.engineSelection || settings?.engineSelection }, engines);
  const engine = picked || (aceJob ? 'ace' : yueJob ? 'yue2' : chosen);
  const musicEntry = (id: MusicEngine, role = 'music') => installedEngines.find(entry => entry.role === role && ['ace-music', 'ace-cover'].includes(entry.id) === (id === 'ace'));
  const isInstalled = (id: MusicEngine) => id === 'ace' ? !!(ace?.installed || ace?.ready) : hasYue2;
  // Choosing the card of an engine that is ready also chooses it for new songs and covers (사용할 엔진 can split them); one
  // that is not installed only shows its setup.
  const pick = (id: MusicEngine) => { setPicked(id); const entry = musicEntry(id), coverEntry = musicEntry(id, 'cover'); if (isInstalled(id) && entry?.available) setDraft({ ...draft, engineSelection: { ...draft.engineSelection, music: entry.id, ...(coverEntry?.available ? { cover: coverEntry.id } : {}) } }); };
  const coverIsAce = (value?: Row) => value?.engineSelection?.cover === 'ace-cover', coverMoves = !!draft.engineSelection && coverIsAce(draft) !== coverIsAce(settings);
  const stateLabel = (id: MusicEngine) => used === id ? '사용 중' : chosen === id ? '저장하면 사용' : '설치됨';
  const selectedModel = options.find(option => option.id === selectedModelId) || options.find(option => option.active) || options.find(option => option.recommended || option.candidateRecommended) || options[0];
  const yueOption = options.find(option => option.id === (recommendation?.optionId || recommendation?.candidateOptionId)) || options.at(-1);
  // ACE Music works but its shared Stem or lyric parts are missing (an install stopped halfway): they can still be added.
  const aceRest = !!ace?.ready && !!ace.disk?.checked && ace.disk.requiredGB > 0;
  const jobPill = (job: Row) => job.status === 'running' ? '설치 중' : '설치 대기';
  const choices: { id: MusicEngine; points: string[]; state: string; blocked: boolean }[] = [
    { id: 'yue2', points: ['보컬곡 · 연주곡, 최대 5분', 'Cover 지원: 가져온 곡을 새 스타일로 다시 만들기', `${window.boks?.platform === 'darwin' ? '' : 'NVIDIA '}VRAM 6 GB 이상${hasYue2 ? '' : spaceShort(yueOption?.disk)}`],
      state: yueJob ? jobPill(yueJob) : hasYue2 ? stateLabel('yue2') : !recommendation ? '확인 중' : recommendation.available ? '설치 가능' : '설치 불가', blocked: !hasYue2 && !!recommendation && !recommendation.available },
    { id: 'ace', points: ['보컬곡 · 연주곡, 최대 8분, 48 kHz 스테레오', 'Cover · 구간 다시 만들기 지원', `NVIDIA VRAM 8 GB 이상 (12 GB 이상 권장)${ace?.ready ? '' : spaceShort(ace?.disk)}`],
      state: aceJob ? jobPill(aceJob) : ace?.installed || ace?.ready ? stateLabel('ace') : !ace ? '확인 중' : ace.supported ? '설치 가능' : '설치 불가', blocked: !!ace && !ace.installed && !ace.supported }
  ];
  const rescanButton = <button className="secondary" disabled={!!busy} title="GPU·메모리·저장 공간을 다시 확인하고 추천 구성을 갱신합니다" onClick={rescan}>{busy === 'system' ? '사양 확인 중…' : '시스템 재검사'}</button>;
  const preview = (plan: Row, disk: Row | undefined, pill: string, action: React.ReactNode) => <section className="auto-install-preview"><div className="auto-install-heading"><div><span className="eyebrow">RECOMMENDED FOR YOUR PC</span><h3>현재 PC 사양에 맞는 {ENGINE_NAMES[engine as MusicEngine]} 추천 구성</h3></div><span className="pill">{pill}</span></div>
    <p className="detected-hardware">{typeof plan.hardware === 'string' ? plan.hardware : Object.values(plan.hardware || {}).join(' · ')}</p>
    <dl className="recommendation-items">{(plan.items || []).map((item: Row) => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>
    {plan.explanation && <p className="field-help">{plan.explanation}</p>}{plan.reason && <p className={plan.available ? 'field-help' : 'job-error'}>{plan.reason}</p>}
    <SpaceNote disk={disk} free={system?.freeSpace} />
    <div className="auto-install-actions">{action}{rescanButton}</div></section>;

  return <section className="settings-panel wide install-panel"><h2>음악 엔진 설치</h2><p>사용할 음악 엔진을 먼저 고르면, 이 PC의 사양에 맞는 구성을 추천하고 필요한 것을 한 번에 설치합니다. 다른 엔진은 나중에 추가로 설치할 수 있습니다.</p>
    <h3 className="install-step" id="engine-choice-title"><span>1</span>음악 엔진 선택</h3>
    <div className="engine-choices" role="radiogroup" aria-labelledby="engine-choice-title">{choices.map(choice => <label key={choice.id} className={`engine-choice${engine === choice.id ? ' selected' : ''}`}>
      <input type="radio" name="music-engine-choice" value={choice.id} checked={engine === choice.id} onChange={() => pick(choice.id)} />
      <div><div className="engine-choice-heading"><strong>{ENGINE_NAMES[choice.id]}</strong><span className={`pill${choice.blocked ? ' blocked' : ''}`}>{choice.state}</span></div><ul>{choice.points.map(point => <li key={point}>{point}</li>)}</ul></div>
    </label>)}</div>
    {used && chosen && chosen !== used && <p className="engine-choice-note" role="status">화면 맨 위의 <strong>설정 저장</strong>을 누르면 {coverMoves ? '음악 생성과 Cover' : '음악 생성'} 엔진이 {ENGINE_NAMES[used]}에서 {ENGINE_NAMES[chosen]}로 바뀝니다.</p>}
    {engine && engine !== chosen && isInstalled(engine) && !(engine === 'ace' ? aceJob : yueJob) && <p className="job-error" role="status">{ENGINE_NAMES[engine]}는 아직 사용할 수 없습니다. {musicEntry(engine)?.reason || '설치 상태를 확인한 뒤 다시 선택하세요.'}</p>}
    {(nativeUpdate || updateJob) && <div className="engine-update" role="status"><div><strong>실행 엔진 새 버전이 있습니다{nativeUpdate ? ` · ${nativeUpdate.from} → ${nativeUpdate.to}` : ''}</strong><p>{hasYue2 ? 'YuE2 곡 생성과 Cover' : 'ACE Music Cover의 원곡 분석'}에 쓰는 프로그램입니다. {nativeUpdate?.downloadMB ? `Cover 분석 모델을 포함해 약 ${nativeUpdate.downloadMB.toLocaleString("ko-KR")} MB를 내려받으며, ` : ''}음악 모델은 다시 받지 않습니다. 정상 실행을 확인한 뒤에 바뀌고, 그전까지는 지금 버전을 그대로 사용합니다.</p></div><button className="primary" disabled={!!busy || !!updateJob || !!yueJob || !!aceJob} onClick={updateNative}>{updateJob ? updateJob.status === 'running' ? '업데이트 중' : '업데이트 대기' : '업데이트'}</button></div>}
    <h3 className="install-step"><span>2</span>추천 구성 설치</h3>
    {!engine && <div className="engine-choice-empty"><p>위에서 음악 엔진을 고르면 이 PC에 맞는 추천 구성을 보여 드립니다.</p><div className="auto-install-actions">{rescanButton}</div></div>}
    {engine === 'yue2' && <>
      {recommendation && preview(recommendation, yueOption?.disk, recommendation.available ? '추천 구성' : '후보 구성 · 설치 불가', <button className="primary" disabled={!!busy || !!yueJob || !recommendation.available || recommendation.installed} onClick={autoInstall}>{yueJob ? jobPill(yueJob) : recommendation.installed ? '설치 완료' : '자동 설치'}</button>)}
      {chosen === 'ace' && !recommendation?.installed && <p className="field-help">YuE2를 설치해도 음악 생성과 Cover는 ACE Music 그대로이며, 아래 사용할 엔진에서 바꿀 수 있습니다.</p>}
      <label className="field-label" htmlFor="model-selection">YuE2 모델 직접 선택 · 파라미터 / 정밀도</label><select id="model-selection" value={selectedModel?.id || ''} onChange={event => setSelectedModelId(event.target.value)}>{!options.length && <option value="">모델 목록 확인 중</option>}{options.map(option => <option key={option.id} value={option.id}>{option.name}{option.active ? ' · 사용 중' : option.recommended ? ' · 이 PC에 추천' : ''}</option>)}</select>
      {selectedModel && <div className={`model-selection-status ${selectedModel.supported ? 'supported' : 'unsupported'}`} role="status"><strong>{selectedModel.supported ? selectedModel.status === 'installed' ? selectedModel.active ? '사용 중인 모델' : '설치 완료' : selectedModel.status === 'repair-needed' ? '복구 설치 필요' : '설치 가능' : '설치 불가'}</strong><p>{selectedModel.reason}</p><p>{selectedModel.description}</p>{selectedModel.experimental && <p>실제 생성 품질과 안정성은 검증 전입니다.</p>}<SpaceNote disk={selectedModel.disk} free={system?.freeSpace} /></div>}
      <button className="primary model-install-button" disabled={!!busy || !!yueJob || !selectedModel?.supported || (selectedModel.active && selectedModel.status === 'installed')} onClick={() => selectedModel && install(selectedModel.id)}>{selectedModel?.status === 'installed' ? selectedModel.active ? '사용 중인 모델' : '이 모델 사용' : '선택한 모델과 필수 구성 설치'}</button>
    </>}
    {engine === 'ace' && ace && <>
      {preview({ ...ace, available: ace.supported }, ace.disk, ace.status === 'repair-needed' ? '복구 설치 필요' : ace.supported ? '추천 구성' : '설치 불가', <button className="primary" disabled={!!busy || !!aceJob || !ace.supported || (ace.ready && !aceRest)} onClick={installAce}>{aceJob ? jobPill(aceJob) : ace.ready ? aceRest ? '나머지 구성 설치' : '설치 완료' : ace.installed ? '다시 설치' : '자동 설치'}</button>)}
      {ace.installed && !ace.ready && ace.message && <p className="job-error">{ace.message}</p>}
      <p className="field-help">모델은 ACE Music 공식 저장소에서 이 PC로 내려받습니다.{hasYue2 && !ace.ready ? ' 설치하면 음악 생성과 Cover 엔진이 ACE Music으로 바뀌며, 아래 사용할 엔진에서 언제든 YuE2로 되돌릴 수 있습니다.' : ''}</p>
    </>}
    <div className="installed-engine-selection"><h3>사용할 엔진</h3><p className="field-help">설치된 엔진 중에서 선택합니다. 엔진이 하나이면 해당 엔진을 자동으로 사용합니다.</p><div className="runtime-paths">{[['music', '음악 생성', '음악 엔진을 먼저 설치하세요'], ['cover', 'Cover', '음악 엔진과 함께 설치됩니다'], ['stems', 'Stem', '음악 엔진과 함께 설치됩니다']].map(([role, label, empty]) => {
      const entries = installedEngines.filter(entry => entry.role === role);
      // Nothing of this role is installed: say what brings it instead of naming an engine nobody chose.
      const missing = !entries.some(entry => entry.available) && !used;
      const selected = draft.engineSelection?.[role] || entries[0]?.id || '';
      const entry = entries.find(item => item.id === selected);
      return <div key={role}><label className="field-label" htmlFor={`engine-${role}`}>{label}</label><select id={`engine-${role}`} value={missing ? '' : selected} disabled={missing || entries.length <= 1} onChange={event => { if (role === 'music') setPicked(event.target.value === 'ace-music' ? 'ace' : 'yue2'); setDraft({ ...draft, engineSelection: { ...draft.engineSelection, [role]: event.target.value } }); }}>{(missing || !entries.length) && <option value="">{empty}</option>}{!missing && entries.map(item => <option key={item.id} value={item.id} disabled={!item.available}>{item.name}{item.available ? '' : ' · 준비 필요'}</option>)}</select>{!missing && entry?.reason && <p className="field-help">{entry.reason}</p>}</div>;
    })}</div></div>
  </section>;
}

// 엔진 & 모델: engines the user has not installed are not listed as if they were required.
export function engineStatusRows(settings: Row, engines: Row[]): Row[] {
  const used = engineInUse(settings, engines), hasYue2 = yue2Installed(settings, engines);
  const rows = engines.filter(engine => engine.optional ? engine.installed : engine.id === 'stems' || hasYue2);
  if (!engines.length) return rows;
  return used ? rows : [{ id: 'music-none', name: '음악 엔진', available: false, status: 'not-installed', message: '위에서 음악 엔진을 골라 설치하세요.' }, ...rows];
}
