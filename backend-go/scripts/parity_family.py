"""Phase 2 parity test: the family dashboard service (Go, via gateway :8080)
vs the .NET backend (:5025).

WRITES TO THE SHARED DATABASE: two disposable families (and everything their
children do: habits, XP, locks, redemptions, vouchers, wallet, games, posts,
watch progress), one admin habit category; all hard-deleted at the end, also
on failure. Never prints secrets. Needs: python -m pip install psycopg2-binary

    python -X utf8 scripts/parity_family.py
"""
import base64, datetime, hashlib, hmac, json, os, sys, time, uuid, urllib.error, urllib.request
import psycopg2

GO, NET = 'http://localhost:8080', 'http://localhost:5025'
ENV = {}
for line in open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '.env'), encoding='utf-8'):
    line = line.strip()
    if line and not line.startswith('#') and '=' in line:
        k, v = line.split('=', 1); ENV[k] = v

results = []
def check(name, ok, detail=''):
    results.append(ok)
    print(('PASS ' if ok else 'FAIL ') + name + (('  -- ' + str(detail)[:300]) if detail and not ok else ''))

def req(base, method, path, body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(base + path, data=data, method=method)
    if body is not None: r.add_header('Content-Type', 'application/json')
    if token: r.add_header('Authorization', 'Bearer ' + token)
    try:
        with urllib.request.urlopen(r, timeout=60) as resp:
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

import re
TS = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$')
def instant(v):
    """Timestamps compare as instants: .NET writes +00:00, Go writes Z."""
    if isinstance(v, str) and TS.match(v):
        return round(datetime.datetime.fromisoformat(v.replace('Z', '+00:00')).timestamp(), 6)
    if isinstance(v, dict): return {k: instant(x) for k, x in v.items()}
    if isinstance(v, list): return [instant(x) for x in v]
    return v

def money(x): return round(float(x), 2) if x is not None else None
def norm_cats(cats):
    return sorted((c['id'], c['key'], c['title'], c['icon'], tuple(sorted(json.dumps(t, sort_keys=True) for t in c['tasks']))) for c in cats)

db = psycopg2.connect(ENV['DATABASE_URL']); db.autocommit = True; cur = db.cursor()
cur.execute("SELECT id FROM admins WHERE NOT is_deleted ORDER BY created_at LIMIT 1")
admin_id = str(cur.fetchone()[0]); ADMIN = mint({'sub': admin_id, 'email': 'admin@test', 'adminId': admin_id})
cur.execute("SELECT youtube_video_id FROM videos WHERE NOT is_deleted LIMIT 1"); video = cur.fetchone()[0]

tag = uuid.uuid4().hex[:8]
families, admin_categories = [], []
today = datetime.date.today()
D = lambda n: (today - datetime.timedelta(days=n)).isoformat()
try:
    # ------------------------------------------------------------ setup: families A (2 kids) and B (1 kid)
    def family(name):
        s, b = req(GO, 'POST', '/api/identity/signup', {'fullName': name, 'email': f'{name.lower()}-{tag}@example.com', 'password': 'secret1', 'pin': '1234'})
        acct = js(b); families.append(acct['familyId']); return acct
    def child(acct, name, emoji):
        s, b = req(GO, 'POST', f"/api/identity/families/{acct['familyId']}/children",
                   {'name': name, 'avatarEmoji': emoji, 'gender': 'girl', 'dateOfBirth': '2018-01-01', 'city': 'Bakı'}, acct['token'])
        return js(b)['childId']
    A, B = family('Alpha'), family('Bravo')
    A1, A2, B1 = child(A, 'Ayla', '🦊'), child(A, 'Arda', '🐻'), child(B, 'Bəhruz', '🦁')
    TA, TB = A['token'], B['token']
    check('setup: 2 families, 3 children', all([A1, A2, B1]))

    # ------------------------------------------------------------ habits
    same('categories (open) identical', 'GET', '/api/habits/categories', status=200, normalize=norm_cats)
    same('categories?familyId without token -> 403', 'GET', f"/api/habits/categories?familyId={A['familyId']}", status=403)
    same('categories?familyId other family -> 403', 'GET', f"/api/habits/categories?familyId={A['familyId']}", token=TB, status=403)
    cats = js(req(GO, 'GET', '/api/habits/categories')[1]); cat = cats[0]['id']
    catalog_task = next(t for c in cats for t in c['tasks'] if not t['isCustom'])
    same('family task xp 15 -> 400', 'POST', f"/api/habits/families/{A['familyId']}/tasks", {'categoryId': cat, 'title': 'X', 'xpValue': 15, 'childIds': [A1]}, TA, 400)
    same('family task no children -> 400', 'POST', f"/api/habits/families/{A['familyId']}/tasks", {'categoryId': cat, 'title': 'X', 'xpValue': 3, 'childIds': []}, TA, 400)
    same('family task other family child -> 403', 'POST', f"/api/habits/families/{A['familyId']}/tasks", {'categoryId': cat, 'title': 'X', 'xpValue': 3, 'childIds': [B1]}, TA, 403)
    same('family task unknown category -> 404', 'POST', f"/api/habits/families/{A['familyId']}/tasks", {'categoryId': str(uuid.uuid4()), 'title': 'X', 'xpValue': 3, 'childIds': [A1]}, TA, 404)
    s, b = req(GO, 'POST', f"/api/habits/families/{A['familyId']}/tasks", {'categoryId': cat, 'title': f'Fərdi {tag}', 'note': ' qeyd ', 'xpValue': 4, 'childIds': [A1]}, TA)
    custom = js(b); check('family task 201 (custom, note trimmed)', s == 201 and custom['isCustom'] and custom['note'] == 'qeyd', b)
    for kid, label in [(A1, 'assigned child sees it'), (A2, 'other child does not')]:
        g = same(f'categories for child: {label}', 'GET', f"/api/habits/categories?familyId={A['familyId']}&childId={kid}", token=TA, status=200, normalize=norm_cats)
        has = any(t['id'] == custom['id'] for c in g for t in c['tasks'])
        check(f'  ... custom task {"present" if kid == A1 else "absent"}', has == (kid == A1))

    tid, base = catalog_task['id'], catalog_task['xpValue']
    awards = []
    for n in (2, 1, 0):
        s, b = req(GO, 'POST', f'/api/habits/children/{A1}/completions', {'taskId': tid, 'logDate': D(n)}, TA); awards.append(js(b))
    check('streak bonus 0,1,2 over 3 days', [a['bonusXp'] for a in awards] == [0, 1, 2] and awards[2]['xpAwarded'] == base + 2, awards)
    same('re-complete same day: same result both', 'POST', f'/api/habits/children/{A1}/completions', {'taskId': tid, 'logDate': D(0)}, TA, 200)
    same('complete unknown task -> 404', 'POST', f'/api/habits/children/{A1}/completions', {'taskId': str(uuid.uuid4()), 'logDate': D(0)}, TA, 404)
    same('complete for other family child -> 403', 'POST', f'/api/habits/children/{B1}/completions', {'taskId': tid, 'logDate': D(0)}, TA, 403)
    same('complete for unknown child -> 404', 'POST', f'/api/habits/children/{uuid.uuid4()}/completions', {'taskId': tid, 'logDate': D(0)}, TA, 404)
    same('completions on a date identical', 'GET', f'/api/habits/children/{A1}/completions?logDate={D(0)}', token=TA, status=200)
    same('streak identical', 'GET', f'/api/habits/children/{A1}/streak?today={D(0)}', token=TA, status=200)
    same('xp identical', 'GET', f'/api/habits/children/{A1}/xp', token=TA, status=200)
    s, _ = req(GO, 'DELETE', f'/api/habits/children/{A1}/completions/{tid}?logDate={D(0)}', token=TA); check('uncomplete 204', s == 204)
    same('after uncomplete: completions identical', 'GET', f'/api/habits/children/{A1}/completions?logDate={D(0)}', token=TA, status=200)
    same('after uncomplete: xp identical', 'GET', f'/api/habits/children/{A1}/xp', token=TA, status=200)
    s, b = req(GO, 'POST', '/api/habits/categories', {'key': f'k{tag}', 'title': f'Test kateqoriya {tag}', 'icon': 'star'}, ADMIN)
    newcat = js(b); admin_categories.append(newcat['id']); check('admin create category 201', s == 201 and newcat['tasks'] == [], b)
    s, b = req(GO, 'POST', f"/api/habits/categories/{newcat['id']}/tasks", {'title': 'Test tapşırıq', 'xpValue': 2}, ADMIN)
    check('admin add catalog task 201', s == 201 and js(b)['isCustom'] is False, b)
    same('create category with family token -> 403', 'POST', '/api/habits/categories', {'key': 'x', 'title': 'x', 'icon': 'x'}, TA, 403)
    same('category missing key -> 400', 'POST', '/api/habits/categories', {'key': ' ', 'title': 'x', 'icon': 'x'}, ADMIN, 400)

    # ------------------------------------------------------------ focus
    same('no active lock -> 204', 'GET', f'/api/focus/children/{A1}/lock/active', token=TA, status=204)
    same('lock 500 minutes -> 400', 'POST', f'/api/focus/children/{A1}/lock', {'minutes': 500, 'reason': 'video_limit'}, TA, 400)
    s, b = req(GO, 'POST', f'/api/focus/children/{A1}/lock', {'minutes': 15, 'reason': 'video_limit'}, TA); lock = js(b)
    s2, b2 = req(NET, 'POST', f'/api/focus/children/{A1}/lock', {'minutes': 15, 'reason': 'video_limit'}, TA)
    check('lock is idempotent across backends (same id)', s == s2 == 200 and js(b2)['id'] == lock['id'], (b, b2))
    same('active lock identical', 'GET', f'/api/focus/children/{A1}/lock/active', token=TA, status=200)
    req(GO, 'POST', f'/api/focus/children/{A1}/screen-time', {'date': D(0), 'secondsDelta': 30}, TA)
    req(NET, 'POST', f'/api/focus/children/{A1}/screen-time', {'date': D(0), 'secondsDelta': 20}, TA)
    g = same('screen time identical (30 + 20)', 'GET', f'/api/focus/children/{A1}/screen-time?date={D(0)}', token=TA, status=200)
    check('  ... total is 50', g and g['totalSeconds'] == 50, g)
    same('screen time delta 0 -> 400', 'POST', f'/api/focus/children/{A1}/screen-time', {'date': D(0), 'secondsDelta': 0}, TA, 400)

    # ------------------------------------------------------------ games (earn XP for the reward store)
    same('game score 101 -> 400', 'POST', f'/api/games/children/{A1}/plays', {'gameId': 'memory', 'score': 101}, TA, 400)
    same('unknown game -> 404', 'POST', f'/api/games/children/{A1}/plays', {'gameId': 'nope', 'score': 50}, TA, 404)
    plays = [js(req(GO, 'POST', f'/api/games/children/{A1}/plays', {'gameId': 'memory', 'score': 100}, TA)[1]) for _ in range(25)]
    check('25 plays at score 100 -> 25 XP each', all(p['xpAwarded'] == 25 and p['gameId'] == 'memory' for p in plays), plays[0])
    same('recent plays identical', 'GET', f'/api/games/children/{A1}/plays?limit=5', token=TA, status=200)

    # ------------------------------------------------------------ leagues
    rw = same('rewards identical', 'GET', f'/api/leagues/children/{A1}/rewards', token=TA, status=200)
    cheapest = min(rw, key=lambda r: r['costXp'])
    same('redeem with no XP -> 400 (same message)', 'POST', f"/api/leagues/children/{A2}/rewards/{cheapest['id']}/redeem", None, TA, 400)
    s, b = req(GO, 'POST', f"/api/leagues/children/{A1}/rewards/{cheapest['id']}/redeem", None, TA); red = js(b)
    check('redeem 200 pending (+ voucher when the reward has a partner)', s == 200 and red['status'] == 'pending', b)
    same('redeem again while pending -> 409', 'POST', f"/api/leagues/children/{A1}/rewards/{cheapest['id']}/redeem", None, TA, 409)
    same('pending redemptions identical', 'GET', f"/api/leagues/pending-redemptions?familyId={A['familyId']}", token=TA, status=200)
    same('pending redemptions of another family -> 403', 'GET', f"/api/leagues/pending-redemptions?familyId={A['familyId']}", token=TB, status=403)
    same('approve from another family -> 403', 'POST', f"/api/leagues/redemptions/{red['id']}/approve", None, TB, 403)
    xp_before = js(req(NET, 'GET', f'/api/habits/children/{A1}/xp', token=TA)[1])['totalXp']
    s, b = req(GO, 'POST', f"/api/leagues/redemptions/{red['id']}/reject", None, TA); check('reject 200', s == 200 and js(b)['status'] == 'rejected', b)
    xp_after = js(req(NET, 'GET', f'/api/habits/children/{A1}/xp', token=TA)[1])['totalXp']
    check('reject refunds the XP (seen by .NET)', xp_after == xp_before + cheapest['costXp'], (xp_before, xp_after))
    s, b = req(NET, 'POST', f"/api/leagues/children/{A1}/rewards/{cheapest['id']}/redeem", None, TA); red2 = js(b)
    check('can redeem again after a rejection (.NET)', s == 200, b)
    s, b = req(GO, 'POST', f"/api/leagues/redemptions/{red2['id']}/approve", None, TA); check('Go approves a .NET redemption', s == 200 and js(b)['status'] == 'approved', b)
    same('approve again -> 409', 'POST', f"/api/leagues/redemptions/{red2['id']}/approve", None, TA, 409)
    same('rewards after approval identical', 'GET', f'/api/leagues/children/{A1}/rewards', token=TA, status=200)

    # ------------------------------------------------------------ wallet
    same('donation campaigns identical', 'GET', '/api/wallet/donation-campaigns', status=200,
         normalize=lambda L: [dict(c, aznAmount=money(c['aznAmount'])) for c in L])
    same('allowance 600 -> 400', 'POST', f'/api/wallet/children/{A1}/allowance', {'amountAzn': 600}, TA, 400)
    s, b = req(GO, 'POST', f'/api/wallet/children/{A1}/allowance', {'amountAzn': 5.50}, TA); check('allowance 200', s == 200 and js(b)['direction'] == 'in', b)
    camp = min(js(req(GO, 'GET', '/api/wallet/donation-campaigns')[1]), key=lambda c: c['xpCost'])
    same('donate without XP -> 400', 'POST', f'/api/wallet/children/{A2}/donations', {'campaignId': camp['id']}, TA, 400)
    same('donate unknown campaign -> 404', 'POST', f'/api/wallet/children/{A1}/donations', {'campaignId': str(uuid.uuid4())}, TA, 404)
    s, b = req(GO, 'POST', f'/api/wallet/children/{A1}/donations', {'campaignId': camp['id']}, TA); don = js(b)
    check('donate 200, balance = 5.50 - campaign AZN', s == 200 and abs(money(don['newBalanceAzn']) - (5.50 - money(camp['aznAmount']))) < 1e-9, b)
    same('balance identical', 'GET', f'/api/wallet/children/{A1}/balance', token=TA, status=200, normalize=lambda x: money(x['balanceAzn']))
    same('transactions identical', 'GET', f'/api/wallet/children/{A1}/transactions', token=TA, status=200,
         normalize=lambda L: [dict(t, amountAzn=money(t['amountAzn'])) for t in L])
    cur.execute('SELECT COUNT(*) FROM vouchers WHERE child_id = %s', (A1,))
    check('vouchers issued for partner-linked reward/campaign', cur.fetchone()[0] >= 1)

    # ------------------------------------------------------------ social
    same('caption 281 chars -> 400', 'POST', f'/api/social/children/{A1}/posts', {'caption': 'a' * 281}, TA, 400)
    s, b = req(GO, 'POST', f'/api/social/children/{A1}/posts', {'caption': f' Salam {tag} ', 'mediaEmoji': '🎨'}, TA); post = js(b)
    check('post 201 pending, caption trimmed', s == 201 and post['approvalStatus'] == 'pending' and post['caption'] == f'Salam {tag}', b)
    a, g, c, n = both('GET', f'/api/social/posts?childId={B1}&limit=50', token=TB)
    gp = next((p for p in g if p['id'] == post['id']), None); np_ = next((p for p in n if p['id'] == post['id']), None)
    check('feed: the post looks identical on both (handle too)', gp and instant(gp) == instant(np_), (gp, np_))
    s, _ = req(GO, 'POST', f"/api/social/children/{B1}/posts/{post['id']}/like", None, TB); req(GO, 'POST', f"/api/social/children/{B1}/posts/{post['id']}/like", None, TB)
    a, g, c, n = both('GET', f'/api/social/posts?childId={B1}&limit=50', token=TB)
    gp = next(p for p in g if p['id'] == post['id']); np_ = next(p for p in n if p['id'] == post['id'])
    check('idempotent like: count 1, likedByMe, same on both', s == 204 and gp['likeCount'] == 1 and gp['likedByMe'] and instant(gp) == instant(np_), (gp, np_))
    same('like a missing post -> 404', 'POST', f'/api/social/children/{B1}/posts/{uuid.uuid4()}/like', None, TB, 404)
    req(NET, 'DELETE', f"/api/social/children/{B1}/posts/{post['id']}/like", token=TB)
    s, b = req(GO, 'POST', f"/api/social/children/{B1}/posts/{post['id']}/comments", {'body': ' Gözəl! '}, TB); cm = js(b)
    check('comment 201', s == 201 and cm['body'] == 'Gözəl!', b)
    same('reply to a comment of another post -> 400', 'POST', f"/api/social/children/{B1}/posts/{post['id']}/comments",
         {'body': 'x', 'parentCommentId': str(uuid.uuid4())}, TB, 400)
    same('comments identical', 'GET', f"/api/social/posts/{post['id']}/comments", token=TB, status=200)
    same('approve by another family -> 403', 'POST', f"/api/social/posts/{post['id']}/approve", None, TB, 403)
    s, _ = req(GO, 'POST', f"/api/social/posts/{post['id']}/approve", None, TA); s2, _ = req(GO, 'POST', f"/api/social/posts/{post['id']}/approve", None, TA)
    check('approve 204, idempotent', s == s2 == 204)
    same('leaderboard identical', 'GET', '/api/social/leaderboard?limit=10', token=TA, status=200,
         normalize=lambda L: sorted((e['childId'], e['handle'], e['avatarEmoji'], e['totalXp']) for e in L))
    a, g, _, _ = both('GET', '/api/social/leaderboard?limit=50', token=TA)
    me = next((e for e in g if e['childId'] == A1), None)
    check('test child on the leaderboard with its handle', me is not None, g[:3])

    # ------------------------------------------------------------ watch progress
    s, b = req(GO, 'POST', f'/api/content/children/{A1}/watch-progress', {'youtubeVideoId': video, 'watchedPct': 40}, TA)
    s2, b2 = req(NET, 'POST', f'/api/content/children/{A1}/watch-progress', {'youtubeVideoId': video, 'watchedPct': 20}, TA)
    check('progress never goes down (Go 40, then .NET 20 -> 40)', js(b)['watchedPct'] == 40 and js(b2)['watchedPct'] == 40, (b, b2))
    same('watch progress identical', 'GET', f'/api/content/children/{A1}/watch-progress', token=TA, status=200)
    same('pct 150 -> 400', 'POST', f'/api/content/children/{A1}/watch-progress', {'youtubeVideoId': video, 'watchedPct': 150}, TA, 400)
    same('unknown video -> 404', 'POST', f'/api/content/children/{A1}/watch-progress', {'youtubeVideoId': 'nope', 'watchedPct': 10}, TA, 404)
    same('watch progress of another family -> 403', 'GET', f'/api/content/children/{A1}/watch-progress', token=TB, status=403)
    same('no token -> 401', 'GET', f'/api/content/children/{A1}/watch-progress', status=401)
finally:
    kids = []
    for f in families:
        cur.execute('SELECT id FROM children WHERE family_id = %s', (f,)); kids += [r[0] for r in cur.fetchall()]
    for k in kids:
        cur.execute('DELETE FROM post_likes WHERE child_id = %s OR post_id IN (SELECT id FROM social_posts WHERE child_id = %s)', (k, k))
        cur.execute('DELETE FROM comment_likes WHERE child_id = %s', (k,))
        cur.execute('DELETE FROM social_comments WHERE child_id = %s OR post_id IN (SELECT id FROM social_posts WHERE child_id = %s)', (k, k))
        cur.execute('DELETE FROM social_posts WHERE child_id = %s', (k,))
        for t in ['xp_transactions', 'habit_completions', 'habit_task_assignments', 'focus_sessions', 'screen_time_entries',
                  'reward_redemptions', 'vouchers', 'wallet_transactions', 'game_results', 'watch_progresses', 'child_profile_change_requests']:
            cur.execute(f'DELETE FROM {t} WHERE child_id = %s', (k,))
    for f in families:
        cur.execute('DELETE FROM habit_task_assignments WHERE task_id IN (SELECT id FROM habit_tasks WHERE family_id = %s)', (f,))
        cur.execute('DELETE FROM habit_tasks WHERE family_id = %s', (f,))
        cur.execute('DELETE FROM password_reset_tokens WHERE parent_id IN (SELECT id FROM parents WHERE family_id = %s)', (f,))
        cur.execute('DELETE FROM children WHERE family_id = %s', (f,)); cur.execute('DELETE FROM parents WHERE family_id = %s', (f,))
        cur.execute('DELETE FROM families WHERE id = %s', (f,))
    for c in admin_categories:
        cur.execute('DELETE FROM habit_tasks WHERE category_id = %s', (c,)); cur.execute('DELETE FROM habit_categories WHERE id = %s', (c,))
    print(f'cleanup: {len(families)} families ({len(kids)} children) and {len(admin_categories)} admin category removed')

print(f'\n{sum(results)}/{len(results)} checks passed')
sys.exit(0 if all(results) else 1)
