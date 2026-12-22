// CrazyGames SDK glue. Only the CrazyGames build (npm run build:crazygames) sets data-platform and loads the SDK;
// on the hub CG is false and everything here does nothing.
export const CG = document.documentElement.dataset.platform === 'crazygames';
let sdk = null; // stays null if the SDK is blocked or fails: the game still works without it
let playing = false, shared = '';

export async function initPortal({ onUser, onSettings, onJoin, onInstant }) {
  if (!CG) return;
  try {
    const s = window.CrazyGames.SDK;
    await s.init();
    const settings = (v) => onSettings(v || {});
    settings(s.game.settings);
    s.game.addSettingsChangeListener(settings);
    if (s.user.isUserAccountAvailable) {
      const named = (u) => u?.username && onUser(u.username);
      named(await s.user.getUser());
      s.user.addAuthListener(named);
    }
    sdk = s;
    s.game.addJoinRoomListener((p) => p?.room && onJoin(String(p.room)));
    if (s.game.inviteParams?.room) onJoin(String(s.game.inviteParams.room));
    else if (s.game.isInstantMultiplayer) onInstant();
  } catch (e) { console.warn('CrazyGames SDK unavailable', e); }
}

// Reports gameplay start/stop and the current room, only when they change.
export function syncPortal(inGame, code, joinable) {
  if (!sdk) return;
  try {
    if (inGame !== playing) { playing = inGame; inGame ? sdk.game.gameplayStart() : sdk.game.gameplayStop(); }
    const key = code ? `${code}:${joinable}` : '';
    if (key === shared) return;
    shared = key;
    code ? sdk.game.updateRoom({ roomId: code, isJoinable: joinable, inviteParams: { room: code } }) : sdk.game.leftRoom();
  } catch (e) { console.warn('CrazyGames SDK call failed', e); }
}

export async function portalInvite(code) {
  try { return (await sdk.game.inviteLink({ room: code })) || code; } catch { return code; }
}
