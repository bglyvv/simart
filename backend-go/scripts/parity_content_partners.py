"""Phase 3 parity test: the content and partners services (Go, via gateway
:8080) vs the .NET backend (:5025).

WRITES TO THE SHARED DATABASE: one disposable family (a child who earns XP,
redeems and donates, so two vouchers get issued), two test playlists with
fake video ids, four reward proposals and the rewards they publish; all
hard-deleted at the end, also on failure. Calls the real YouTube Data API
(both backends need a YouTube key). Never prints secrets.
Needs: python -m pip install psycopg2-binary

    python -X utf8 scripts/parity_content_partners.py
"""
import base64, datetime, hashlib, hmac, json, os, re, sys, time, uuid, urllib.error, urllib.request
import psycopg2

GO, NET = 'http://localhost:8080', 'http://localhost:5025'
ENV = {}
for line in open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '.env'), encoding='utf-8'):
    line = line.strip()
    if line and not line.startswith('#') and '=' in line:
        k, v = line.split('=', 1); ENV[k] = v

results = []
def check(name, ok, detail=''):
    results.append(bool(ok))
    print(('PASS ' if ok else 'FAIL ') + name + (('  -- ' + str(detail)[:300]) if detail and not ok else ''))

def req(base, method, path, body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(base + path, data=data, method=method)
    if body is not None: r.add_header('Content-Type', 'application/json')
    if token: r.add_header('Authorization', 'Bearer ' + token)
    try:
        with urllib.request.urlopen(r, timeout=120) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()

def js(b):
    try: return json.loads(b) if b else None
    except Exception: return b

def both(method, path, body=None, token=None):
    a, b1 = req(GO, method, path, body, token); c, b2 = req(NET, method, path, body, token)
    return a, js(b1), c, js(b2)

def same(name, method, path, body=None, token=None, status=None, normalize=lambda x: x):
    a, g, c, n = both(method, path, body, token)
    ok = a == c and (status is None or a == status) and normalize(instant(g)) == normalize(instant(n))
    check(name, ok, f'go {a} {g} | net {c} {n}')
    return g

def b64(d): return base64.urlsafe_b64encode(d).rstrip(b'=').decode()
def mint(claims):
    head = b64(json.dumps({'alg': 'HS256', 'typ': 'JWT'}).encode())
    payload = dict(claims, iss=ENV.get('JWT_ISSUER', 'SimartBackend'), aud=ENV.get('JWT_AUDIENCE', 'SimartFrontend'), exp=int(time.time()) + 3600)
    body = b64(json.dumps(payload).encode())
    sig = b64(hmac.new(ENV['JWT_SIGNING_KEY'].encode(), f'{head}.{body}'.encode(), hashlib.sha256).digest())
    return f'{head}.{body}.{sig}'

TS = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$')
def instant(v):
    """Timestamps compare as instants: .NET writes +00:00, Go writes Z."""
    if isinstance(v, str) and TS.match(v):
        return round(datetime.datetime.fromisoformat(v.replace('Z', '+00:00')).timestamp(), 6)
    if isinstance(v, dict): return {k: instant(x) for k, x in v.items()}
    if isinstance(v, list): return [instant(x) for x in v]
    return v

def unordered(L):
    return sorted(json.dumps(x, sort_keys=True) for x in L) if isinstance(L, list) else L

db = psycopg2.connect(ENV['DATABASE_URL']); db.autocommit = True; cur = db.cursor()
cur.execute("SELECT id FROM admins WHERE NOT is_deleted ORDER BY created_at LIMIT 1")
admin_id = str(cur.fetchone()[0]); ADMIN = mint({'sub': admin_id, 'email': 'admin@test', 'adminId': admin_id})
cur.execute("SELECT youtube_playlist_id FROM playlists WHERE NOT is_deleted AND youtube_playlist_id IS NOT NULL LIMIT 1")
real_playlist = cur.fetchone()[0]
# a reward and a donation campaign that issue vouchers, from two different partners
cur.execute("""SELECT r.id, p.email FROM rewards r JOIN partners p ON p.id = r.partner_id
               WHERE NOT r.is_deleted AND r.partner_id IS NOT NULL ORDER BY r.cost_xp LIMIT 1""")
reward_id, reward_partner = cur.fetchone(); reward_id = str(reward_id)
cur.execute("""SELECT c.id, p.email FROM donation_campaigns c JOIN partners p ON p.id = c.partner_id
               WHERE c.partner_id IS NOT NULL AND p.email <> %s ORDER BY c.xp_cost LIMIT 1""", (reward_partner,))
campaign_id, campaign_partner = cur.fetchone(); campaign_id = str(campaign_id)
DEMO_PASSWORD = 'Partner_Demo_2026!'  # the seeded demo partners' documented shared password

tag = uuid.uuid4().hex[:8]
families, playlists, proposals, rewards = [], [], [], []
V = lambda n: f'zz{tag}{n}'  # disposable fake YouTube video ids
try:
    # ================================================================ content
    same('playlists (open) identical', 'GET', '/api/content/playlists', status=200)
    same('playlists ?audience=child identical', 'GET', '/api/content/playlists?audience=child', status=200)
    same('playlists ?audience=parent identical', 'GET', '/api/content/playlists?audience=parent', status=200)
    same('playlists ?audience=x -> 400', 'GET', '/api/content/playlists?audience=x', status=400)
    same('playlists ?audience= (empty) -> 400', 'GET', '/api/content/playlists?audience=', status=400)

    s, b = req(GO, 'POST', '/api/identity/signup', {'fullName': 'Content', 'email': f'content-{tag}@example.com', 'password': 'secret1', 'pin': '1234'})
    fam = js(b); families.append(fam['familyId']); TF = fam['token']
    # before any test playlist exists: a fake YouTube id would make YouTube reject the scan
    same('sync with family token -> 403', 'POST', '/api/content/sync', None, TF, 403)
    same('sync (real YouTube API) identical', 'POST', '/api/content/sync', None, ADMIN, 200, normalize=unordered)
    pl_body = {'title': f' Test pleylist {tag} ', 'audience': 'child', 'description': ' təsvir ', 'colorFrom': '#111111', 'colorTo': '#222222'}
    same('create playlist without token -> 401', 'POST', '/api/content/playlists', pl_body, status=401)
    same('create playlist with family token -> 403', 'POST', '/api/content/playlists', pl_body, TF, 403)
    same('create playlist no title -> 400', 'POST', '/api/content/playlists', dict(pl_body, title=' '), ADMIN, 400)
    same('create playlist bad audience -> 400', 'POST', '/api/content/playlists', dict(pl_body, audience='kids'), ADMIN, 400)
    same('create playlist no colour -> 400', 'POST', '/api/content/playlists', dict(pl_body, colorTo=''), ADMIN, 400)
    same('create playlist existing YouTube id -> 409', 'POST', '/api/content/playlists', dict(pl_body, youtubePlaylistId=real_playlist), ADMIN, 409)

    s, b = req(GO, 'POST', '/api/content/playlists', dict(pl_body, youtubePlaylistId='  '), ADMIN); manual = js(b)
    playlists.append(manual['id'])
    check('Go: manual playlist 201 (publicId = db id, trimmed)', s == 201 and manual['publicId'] == manual['id']
          and manual['youtubePlaylistId'] is None and manual['title'] == f'Test pleylist {tag}' and manual['description'] == 'təsvir', b)
    fake_yt = f'PLzz{tag}'
    s, b = req(NET, 'POST', '/api/content/playlists', dict(pl_body, youtubePlaylistId=fake_yt, audience='parent'), ADMIN); ytpl = js(b)
    playlists.append(ytpl['id']); check('.NET: playlist with a YouTube id 201', s == 201 and ytpl['publicId'] == fake_yt, b)
    same('same YouTube id again -> 409 on both', 'POST', '/api/content/playlists', dict(pl_body, youtubePlaylistId=fake_yt), ADMIN, 409)

    same('verify-youtube empty -> 400', 'POST', '/api/content/playlists/verify-youtube', {'youtubePlaylistId': ' '}, ADMIN, 400)
    same('verify-youtube real playlist identical', 'POST', '/api/content/playlists/verify-youtube', {'youtubePlaylistId': real_playlist}, ADMIN, 200)
    same('verify-youtube unknown -> 404', 'POST', '/api/content/playlists/verify-youtube', {'youtubePlaylistId': 'PLdoesnotexist000'}, ADMIN, 404)
    imp = dict(pl_body, youtubePlaylistId='PLdoesnotexist000')
    same('import-youtube no id -> 400', 'POST', '/api/content/playlists/import-youtube', dict(imp, youtubePlaylistId=None), ADMIN, 400)
    same('import-youtube no title -> 400', 'POST', '/api/content/playlists/import-youtube', dict(imp, title=''), ADMIN, 400)
    same('import-youtube existing -> 409', 'POST', '/api/content/playlists/import-youtube', dict(imp, youtubePlaylistId=real_playlist), ADMIN, 409)
    same('import-youtube unknown on YouTube -> 404', 'POST', '/api/content/playlists/import-youtube', imp, ADMIN, 404)


    vid = {'youtubeVideoId': V(1), 'title': ' Test video ', 'duration': '1:02:03', 'audience': 'child', 'youtubePlaylistId': manual['publicId']}
    same('assign: no video id -> 400', 'POST', '/api/content/videos', dict(vid, youtubeVideoId=''), ADMIN, 400)
    same('assign: no title -> 400', 'POST', '/api/content/videos', dict(vid, title=''), ADMIN, 400)
    same('assign: bad audience -> 400', 'POST', '/api/content/videos', dict(vid, audience='x'), ADMIN, 400)
    same('assign: unknown playlist -> 404', 'POST', '/api/content/videos', dict(vid, youtubePlaylistId='PLnope'), ADMIN, 404)
    s, b = req(GO, 'POST', '/api/content/videos', vid, ADMIN); v1 = js(b)
    check('Go: assign to a manual playlist 201', s == 201 and v1['playlistId'] == manual['id'] and v1['title'] == 'Test video', b)
    s, b = req(NET, 'POST', '/api/content/videos', dict(vid, youtubeVideoId=V(2), duration='0:09'), ADMIN)
    check('.NET: second video in the same playlist 201', s == 201, b)
    s, b = req(GO, 'POST', '/api/content/videos', dict(vid, youtubeVideoId=V(3), youtubePlaylistId=None), ADMIN)
    check('Go: assign to no playlist (playlistId null)', s == 201 and js(b)['playlistId'] is None, b)
    cur.execute('SELECT youtube_video_id, sort_order FROM videos WHERE playlist_id = %s ORDER BY sort_order', (manual['id'],))
    check('sort order continues across backends (0, 1)', cur.fetchall() == [(V(1), 0), (V(2), 1)])
    same('playlists after assign identical', 'GET', '/api/content/playlists', status=200)
    same('playlist videos (by db id) identical', 'GET', f"/api/content/playlists/{manual['publicId']}/videos", token=ADMIN, status=200)
    same('playlist videos unknown -> 404', 'GET', '/api/content/playlists/PLnope/videos', token=ADMIN, status=404)

    same('move: unknown video -> 404', 'POST', f'/api/content/videos/{V(9)}/move', {'youtubePlaylistId': fake_yt}, ADMIN, 404)
    same('move: unknown playlist -> 404', 'POST', f'/api/content/videos/{V(2)}/move', {'youtubePlaylistId': 'PLnope'}, ADMIN, 404)
    s, _ = req(GO, 'POST', f'/api/content/videos/{V(2)}/move', {'youtubePlaylistId': fake_yt}, ADMIN); check('Go: move to the YouTube-id playlist 204', s == 204)
    same('playlist videos (by YouTube id) identical', 'GET', f'/api/content/playlists/{fake_yt}/videos', token=ADMIN, status=200)
    s, _ = req(NET, 'POST', f'/api/content/videos/{V(2)}/move', {'youtubePlaylistId': manual['publicId']}, ADMIN); check('.NET: move back 204', s == 204)

    s, _ = req(GO, 'DELETE', f'/api/content/videos/{V(3)}', token=ADMIN); check('Go: delete video 204', s == 204)
    same('delete again -> 404 on both', 'DELETE', f'/api/content/videos/{V(3)}', token=ADMIN, status=404)
    same('delete video with family token -> 403', 'DELETE', f'/api/content/videos/{V(1)}', token=TF, status=403)
    same('deleted videos identical', 'GET', '/api/content/deleted-videos', token=ADMIN, status=200)
    s, _ = req(NET, 'POST', f'/api/content/videos/{V(3)}/restore', token=ADMIN); check('.NET restores a Go delete 204', s == 204)
    same('restore again -> 404 on both', 'POST', f'/api/content/videos/{V(3)}/restore', token=ADMIN, status=404)

    req(NET, 'DELETE', f'/api/content/videos/{V(2)}', token=ADMIN)  # deleted on its own, before the playlist
    s, _ = req(GO, 'DELETE', f"/api/content/playlists/{manual['publicId']}", token=ADMIN); check('Go: delete playlist 204', s == 204)
    cur.execute('SELECT youtube_video_id, is_deleted FROM videos WHERE playlist_id = %s ORDER BY sort_order', (manual['id'],))
    check('cascade: both videos deleted', cur.fetchall() == [(V(1), True), (V(2), True)])
    same('delete playlist again -> 404', 'DELETE', f"/api/content/playlists/{manual['publicId']}", token=ADMIN, status=404)
    same('deleted playlists identical', 'GET', '/api/content/deleted-playlists', token=ADMIN, status=200)
    same('deleted videos (playlist deleted too) identical', 'GET', '/api/content/deleted-videos', token=ADMIN, status=200)
    same('deleted playlist videos identical', 'GET', f"/api/content/playlists/{manual['publicId']}/videos", token=ADMIN, status=200)
    s, _ = req(NET, 'POST', f"/api/content/playlists/{manual['publicId']}/restore", token=ADMIN); check('.NET restores a Go playlist delete', s == 204)
    cur.execute('SELECT youtube_video_id, is_deleted FROM videos WHERE playlist_id = %s ORDER BY sort_order', (manual['id'],))
    check('restore brings back only the cascaded video', cur.fetchall() == [(V(1), False), (V(2), True)])
    req(NET, 'DELETE', f'/api/content/playlists/{fake_yt}', token=ADMIN)
    s, _ = req(GO, 'POST', f'/api/content/playlists/{fake_yt}/restore', token=ADMIN); check('Go restores a .NET playlist delete', s == 204)
    same('restore playlist again -> 404', 'POST', f'/api/content/playlists/{fake_yt}/restore', token=ADMIN, status=404)
    same('playlists at the end identical', 'GET', '/api/content/playlists', status=200)

    # ================================================================ partners: vouchers
    def plogin(email):
        s, b = req(GO, 'POST', '/api/partners/login', {'email': email, 'password': DEMO_PASSWORD}); return js(b)['token']
    PR, PC = plogin(reward_partner), plogin(campaign_partner)
    s, b = req(GO, 'POST', f"/api/identity/families/{fam['familyId']}/children",
               {'name': 'Vaqif', 'avatarEmoji': '🦊', 'gender': 'boy', 'dateOfBirth': '2018-01-01', 'city': 'Bakı'}, TF)
    kid = js(b)['childId']
    for _ in range(40):
        req(GO, 'POST', f'/api/games/children/{kid}/plays', {'gameId': 'memory', 'score': 100}, TF)  # 1000 XP
    s, b = req(GO, 'POST', f'/api/leagues/children/{kid}/rewards/{reward_id}/redeem', None, TF); red = js(b)
    code = red.get('voucherCode') if isinstance(red, dict) else None
    check('setup: redeem issues a voucher', s == 200 and code, b)
    same('voucher identical (owning partner)', 'GET', f'/api/partners/vouchers/{code}', token=PR, status=200)
    same('voucher of another partner -> 403', 'GET', f'/api/partners/vouchers/{code}', token=PC, status=403)
    same('voucher with family token -> 403', 'GET', f'/api/partners/vouchers/{code}', token=TF, status=403)
    same('voucher without token -> 401', 'GET', f'/api/partners/vouchers/{code}', status=401)
    same('unknown voucher -> 404', 'GET', '/api/partners/vouchers/NOPE0000', token=PR, status=404)
    same('fulfil before parent approval -> 409', 'POST', f'/api/partners/vouchers/{code}/fulfill', None, PR, 409)
    req(GO, 'POST', f"/api/leagues/redemptions/{red['id']}/approve", None, TF)
    s, b = req(GO, 'POST', f'/api/partners/vouchers/{code}/fulfill', None, PR)
    check('Go: fulfil after approval 200', s == 200 and js(b)['status'] == 'fulfilled' and js(b)['fulfilledAt'], b)
    same('fulfil again -> 409', 'POST', f'/api/partners/vouchers/{code}/fulfill', None, PR, 409)
    s, b = req(GO, 'POST', f'/api/wallet/children/{kid}/donations', {'campaignId': campaign_id}, TF); dcode = (js(b) or {}).get('voucherCode')
    check('setup: donation issues a voucher', s == 200 and dcode, b)
    s, b = req(NET, 'POST', f'/api/partners/vouchers/{dcode}/fulfill', None, PC)
    check('.NET: donation voucher fulfils at once', s == 200, b)
    same('fulfilled donation voucher identical', 'GET', f'/api/partners/vouchers/{dcode}', token=PC, status=200)

    # ================================================================ partners: reward proposals
    prop = {'title': f' Təklif {tag} ', 'description': ' Təsvir ', 'costXp': 300, 'icon': 'gift'}
    same('proposal no title -> 400', 'POST', '/api/partners/reward-proposals', dict(prop, title=' '), PR, 400)
    same('proposal cost 0 -> 400', 'POST', '/api/partners/reward-proposals', dict(prop, costXp=0), PR, 400)
    same('proposal cost 5001 -> 400', 'POST', '/api/partners/reward-proposals', dict(prop, costXp=5001), PR, 400)
    same('proposal with admin token -> 403', 'POST', '/api/partners/reward-proposals', prop, ADMIN, 403)
    def submit(base, body=prop):
        s, b = req(base, 'POST', '/api/partners/reward-proposals', body, PR); p = js(b); proposals.append(p['id']); return s, p
    s, p1 = submit(GO)
    check('Go: submit 200 (as .NET), pending admin review, 1 event', s == 200 and p1['status'] == 'pending_admin_review'
          and p1['title'] == f'Təklif {tag}' and len(p1['events']) == 1, p1)
    same('partner proposals identical', 'GET', '/api/partners/reward-proposals', token=PR, status=200)
    same('admin proposals identical', 'GET', '/api/admin/reward-proposals', token=ADMIN, status=200)
    same('admin proposals ?status identical', 'GET', '/api/admin/reward-proposals?status=pending_admin_review', token=ADMIN, status=200)
    same('admin list with partner token -> 403', 'GET', '/api/admin/reward-proposals', token=PR, status=403)

    # edit (Go) -> partner approves (.NET) -> published
    same('edit invalid -> 400', 'POST', f"/api/admin/reward-proposals/{p1['id']}/edit", dict(prop, costXp=0), ADMIN, 400)
    same('edit unknown -> 404', 'POST', f'/api/admin/reward-proposals/{uuid.uuid4()}/edit', prop, ADMIN, 404)
    s, b = req(GO, 'POST', f"/api/admin/reward-proposals/{p1['id']}/edit", dict(prop, costXp=350, icon='book'), ADMIN); e1 = js(b)
    check('Go: edit -> waiting for the partner, change note', s == 200 and e1['status'] == 'admin_edited_pending_partner'
          and 'CostXp: 300 → 350' in (e1['events'][-1]['note'] or ''), b)
    same('approve by another partner -> 403', 'POST', f"/api/partners/reward-proposals/{p1['id']}/approve", None, PC, 403)
    s, b = req(NET, 'POST', f"/api/partners/reward-proposals/{p1['id']}/approve", None, PR); a1 = js(b)
    check('.NET: partner approves a Go edit -> published', s == 200 and a1['status'] == 'approved' and a1['publishedRewardId'], b)
    if isinstance(a1, dict) and a1.get('publishedRewardId'): rewards.append(a1['publishedRewardId'])
    same('approved proposal history identical', 'GET', '/api/partners/reward-proposals', token=PR, status=200)
    same('accept an approved proposal -> 409', 'POST', f"/api/admin/reward-proposals/{p1['id']}/accept", None, ADMIN, 409)

    # submitted on .NET -> accepted on Go
    s, p2 = submit(NET)
    s, b = req(GO, 'POST', f"/api/admin/reward-proposals/{p2['id']}/accept", None, ADMIN); a2 = js(b)
    check('Go: accept a .NET proposal -> published reward', s == 200 and a2['status'] == 'approved' and a2['publishedRewardId'], b)
    if isinstance(a2, dict) and a2.get('publishedRewardId'): rewards.append(a2['publishedRewardId'])
    cur.execute('SELECT title, cost_xp, partner_id IS NOT NULL FROM rewards WHERE id = %s', (a2.get('publishedRewardId'),))
    check('  ... reward row has the partner', cur.fetchone() == (f'Təklif {tag}', 300, True))

    # edit (.NET) -> partner rejects (Go) -> admin accepts (Go)
    s, p3 = submit(GO)
    req(NET, 'POST', f"/api/admin/reward-proposals/{p3['id']}/edit", dict(prop, title='Başqa ad'), ADMIN)
    s, b = req(GO, 'POST', f"/api/partners/reward-proposals/{p3['id']}/reject", {'note': ' Razı deyilik '}, PR); r3 = js(b)
    check('Go: partner rejects the edit -> back to the admin', s == 200 and r3['status'] == 'rejected_by_partner', b)
    same('partner approves after rejecting -> 409', 'POST', f"/api/partners/reward-proposals/{p3['id']}/approve", None, PR, 409)
    s, b = req(GO, 'POST', f"/api/admin/reward-proposals/{p3['id']}/accept", None, ADMIN); a3 = js(b)
    check('Go: admin accepts after the rejection', s == 200 and a3['status'] == 'approved', b)
    if isinstance(a3, dict) and a3.get('publishedRewardId'): rewards.append(a3['publishedRewardId'])

    # decline
    s, p4 = submit(GO)
    s, b = req(GO, 'POST', f"/api/admin/reward-proposals/{p4['id']}/decline", {'note': 'Uyğun deyil'}, ADMIN)
    check('Go: decline -> terminal', s == 200 and js(b)['status'] == 'declined_by_admin', b)
    same('decline again -> 409', 'POST', f"/api/admin/reward-proposals/{p4['id']}/decline", {'note': 'x'}, ADMIN, 409)
    same('edit a declined proposal -> 409', 'POST', f"/api/admin/reward-proposals/{p4['id']}/edit", prop, ADMIN, 409)
    same('admin proposals at the end identical', 'GET', '/api/admin/reward-proposals', token=ADMIN, status=200)
finally:
    for f in families:
        cur.execute('SELECT id FROM children WHERE family_id = %s', (f,))
        for (k,) in cur.fetchall():
            for t in ['xp_transactions', 'reward_redemptions', 'vouchers', 'wallet_transactions', 'game_results', 'watch_progresses']:
                cur.execute(f'DELETE FROM {t} WHERE child_id = %s', (k,))
        cur.execute('DELETE FROM children WHERE family_id = %s', (f,)); cur.execute('DELETE FROM parents WHERE family_id = %s', (f,))
        cur.execute('DELETE FROM families WHERE id = %s', (f,))
    for p in proposals:
        cur.execute('DELETE FROM reward_proposal_events WHERE proposal_id = %s', (p,))
        cur.execute('DELETE FROM reward_proposals WHERE id = %s', (p,))
    for r in rewards:
        cur.execute('DELETE FROM reward_redemptions WHERE reward_id = %s', (r,)); cur.execute('DELETE FROM rewards WHERE id = %s', (r,))
    cur.execute('DELETE FROM watch_progresses WHERE video_id IN (SELECT id FROM videos WHERE youtube_video_id LIKE %s)', (f'zz{tag}%',))
    cur.execute('DELETE FROM videos WHERE youtube_video_id LIKE %s', (f'zz{tag}%',))
    for p in playlists:
        cur.execute('DELETE FROM videos WHERE playlist_id = %s', (p,)); cur.execute('DELETE FROM playlists WHERE id = %s', (p,))
    print(f'cleanup: {len(families)} family, {len(playlists)} playlists, {len(proposals)} proposals, {len(rewards)} rewards removed')

print(f'\n{sum(results)}/{len(results)} checks passed')
sys.exit(0 if all(results) else 1)
