"""Parity + compatibility test: Go gateway (:8080) vs .NET backend (:5025).

Sends the same requests to both and compares status codes and bodies, and
checks that accounts, password hashes, PINs and tokens work across the two
backends in both directions.

WRITES TO THE SHARED DATABASE: it creates disposable families, a book, an
image and contact messages, then hard-deletes everything it created (also on
failure). Admin endpoints are called with a token minted from JWT_SIGNING_KEY
for the existing admin's id, so no admin password is needed. Never prints
secrets. Needs: python -m pip install psycopg2-binary

Run with all three Go services, the gateway and the .NET backend up:
    python -X utf8 scripts/parity_test.py
Note: it uses up the contact form's rate limit for 127.0.0.1 (15 minutes).
"""
import base64, hashlib, hmac, json, os, time, uuid, urllib.request, urllib.error, sys
import psycopg2

GO, NET = 'http://localhost:8080', 'http://localhost:5025'
ENV = {}
for line in open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '.env'), encoding='utf-8'):
    line = line.strip()
    if line and not line.startswith('#') and '=' in line:
        k, v = line.split('=', 1); ENV[k] = v

results = []
def check(name, ok, detail=''):
    results.append((ok, name, detail))
    print(('PASS ' if ok else 'FAIL ') + name + (('  -- ' + detail) if detail and not ok else ''))

def req(base, method, path, body=None, token=None, raw=None, headers=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    r = urllib.request.Request(base + path, data=data, method=method)
    if body is not None and raw is None: r.add_header('Content-Type', 'application/json')
    if token: r.add_header('Authorization', 'Bearer ' + token)
    for k, v in (headers or {}).items(): r.add_header(k, v)
    try:
        with urllib.request.urlopen(r, timeout=60) as resp:
            b = resp.read(); return resp.status, b, dict(resp.headers)
    except urllib.error.HTTPError as e:
        b = e.read(); return e.code, b, dict(e.headers)

def js(b):
    try: return json.loads(b) if b else None
    except Exception: return b

def b64(d): return base64.urlsafe_b64encode(d).rstrip(b'=').decode()
def mint(claims):
    head = b64(json.dumps({'alg': 'HS256', 'typ': 'JWT'}).encode())
    payload = dict(claims, iss=ENV.get('JWT_ISSUER', 'SimartBackend'), aud=ENV.get('JWT_AUDIENCE', 'SimartFrontend'),
                   exp=int(time.time()) + 3600)
    body = b64(json.dumps(payload).encode())
    sig = b64(hmac.new(ENV['JWT_SIGNING_KEY'].encode(), f'{head}.{body}'.encode(), hashlib.sha256).digest())
    return f'{head}.{body}.{sig}'

db = psycopg2.connect(ENV['DATABASE_URL'])
db.autocommit = True
cur = db.cursor()
cur.execute("SELECT id FROM admins WHERE NOT is_deleted ORDER BY created_at LIMIT 1")
admin_id = str(cur.fetchone()[0])
ADMIN = mint({'sub': admin_id, 'email': 'admin@test', 'adminId': admin_id})

created_families, created_books, created_images = [], [], []
tag = uuid.uuid4().hex[:8]
try:
    # ------------------------------------------------------------ signup / login, both directions
    em_go, em_net = f'go-{tag}@example.com', f'net-{tag}@example.com'
    s, b, h = req(GO, 'POST', '/api/identity/signup', {'fullName': 'Go Test', 'email': em_go.upper(), 'password': 'secret1', 'pin': '1234'})
    go_acct = js(b); check('go signup 201 + Location', s == 201 and h.get('Location', '').startswith('/api/identity/families/'), f'{s} {b[:200]}')
    check('go signup body shape', set(go_acct) == {'familyId', 'parentId', 'fullName', 'email', 'token'} and go_acct['email'] == em_go)
    created_families.append(go_acct['familyId'])
    s, b, _ = req(NET, 'POST', '/api/identity/signup', {'fullName': 'Net Test', 'email': em_net, 'password': 'secret1', 'pin': '1234'})
    net_acct = js(b); created_families.append(net_acct['familyId']); check('net signup 201', s == 201)

    s, b, _ = req(NET, 'POST', '/api/identity/login', {'email': em_go, 'password': 'secret1'})
    check('.NET verifies a Go-made password hash', s == 200, f'{s} {b[:120]}')
    s, b, _ = req(GO, 'POST', '/api/identity/login', {'email': em_net, 'password': 'secret1'})
    check('Go verifies a .NET-made password hash', s == 200, f'{s} {b[:120]}')
    go_login = js(b)
    check('Go login body shape', go_login and set(go_login) == {'familyId', 'parentId', 'fullName', 'email', 'token'})

    for label, body in [('duplicate email', {'fullName': 'X', 'email': em_go, 'password': 'secret1', 'pin': '1234'}),
                        ('short password', {'fullName': 'X', 'email': f'x{tag}@e.com', 'password': '123', 'pin': '1234'}),
                        ('bad pin', {'fullName': 'X', 'email': f'x{tag}@e.com', 'password': 'secret1', 'pin': '12a4'}),
                        ('no name', {'fullName': ' ', 'email': f'x{tag}@e.com', 'password': 'secret1', 'pin': '1234'})]:
        a, b1, _ = req(GO, 'POST', '/api/identity/signup', body); c, b2, _ = req(NET, 'POST', '/api/identity/signup', body)
        check(f'signup {label}: same status+body', a == c and js(b1) == js(b2), f'go {a} {b1[:100]} / net {c} {b2[:100]}')
    a, b1, _ = req(GO, 'POST', '/api/identity/login', {'email': em_go, 'password': 'wrong!'})
    c, b2, _ = req(NET, 'POST', '/api/identity/login', {'email': em_go, 'password': 'wrong!'})
    check('login wrong password parity', a == c == 401 and js(b1) == js(b2), f'{a} {b1} / {c} {b2}')

    # ------------------------------------------------------------ tokens work across backends
    tok_go, tok_net, fam_go, fam_net = go_acct['token'], net_acct['token'], go_acct['familyId'], net_acct['familyId']
    s, _, _ = req(NET, 'GET', f'/api/identity/families/{fam_go}/children', token=tok_go)
    check('.NET accepts a Go-issued token', s == 200, str(s))
    s, _, _ = req(GO, 'GET', f'/api/identity/families/{fam_net}/children', token=tok_net)
    check('Go accepts a .NET-issued token', s == 200, str(s))

    # ------------------------------------------------------------ children
    child_body = {'name': ' Test Uşaq ', 'avatarEmoji': '🦊', 'gender': 'girl', 'dateOfBirth': '2018-05-01', 'city': ' Bakı '}
    s, b, h = req(GO, 'POST', f'/api/identity/families/{fam_go}/children', child_body, tok_go)
    child = js(b); check('go add child 201', s == 201 and h.get('Location') == f"/api/identity/children/{child['childId']}", f'{s} {b[:200]}')
    check('child body', child['name'] == 'Test Uşaq' and child['city'] == 'Bakı' and child['dateOfBirth'] == '2018-05-01' and child['hasPin'] is False, str(child))
    s, _, h = req(GO, 'POST', f'/api/identity/families/{fam_go}/children', child_body)
    check('add child without token 401 + WWW-Authenticate', s == 401 and 'Bearer' in {k.lower(): v for k, v in h.items()}.get('www-authenticate', ''), str(s))
    a, _, _ = req(GO, 'POST', f'/api/identity/families/{fam_net}/children', child_body, tok_go)
    c, _, _ = req(NET, 'POST', f'/api/identity/families/{fam_net}/children', child_body, tok_go)
    check('add child to another family 403 (both)', a == c == 403, f'{a}/{c}')
    bad = dict(child_body, gender='x')
    a, b1, _ = req(GO, 'POST', f'/api/identity/families/{fam_go}/children', bad, tok_go)
    c, b2, _ = req(NET, 'POST', f'/api/identity/families/{fam_go}/children', bad, tok_go)
    check('add child bad gender parity', a == c == 400 and js(b1) == js(b2), f'{b1} / {b2}')
    a, b1, _ = req(GO, 'GET', f'/api/identity/families/{fam_go}/children', token=tok_go)
    c, b2, _ = req(NET, 'GET', f'/api/identity/families/{fam_go}/children', token=tok_go)
    check('get children: identical JSON', a == c == 200 and js(b1) == js(b2), f'{b1[:200]} / {b2[:200]}')
    cid = child['childId']

    # ------------------------------------------------------------ PINs
    s, b, _ = req(GO, 'POST', '/api/identity/verify-pin', {'pin': '1234'}, tok_go); check('verify own pin true', js(b) == {'valid': True})
    s, b, _ = req(GO, 'POST', '/api/identity/verify-pin', {'pin': '0000'}, tok_go); check('verify own pin false (200)', s == 200 and js(b) == {'valid': False})
    a, b1, _ = req(GO, 'POST', '/api/identity/change-pin', {'currentPin': '0000', 'newPin': '5678'}, tok_go)
    c, b2, _ = req(NET, 'POST', '/api/identity/change-pin', {'currentPin': '0000', 'newPin': '5678'}, tok_go)
    check('change pin wrong current parity', a == c == 400 and js(b1) == js(b2), f'{b1}/{b2}')
    a, b1, _ = req(GO, 'POST', '/api/identity/change-pin', {'currentPin': '1234', 'newPin': '56'}, tok_go)
    c, b2, _ = req(NET, 'POST', '/api/identity/change-pin', {'currentPin': '1234', 'newPin': '56'}, tok_go)
    check('change pin bad format parity', a == c == 400 and js(b1) == js(b2), f'{b1}/{b2}')
    s, _, _ = req(GO, 'POST', '/api/identity/change-pin', {'currentPin': '1234', 'newPin': '5678'}, tok_go); check('change pin 204', s == 204)
    s, b, _ = req(NET, 'POST', '/api/identity/verify-pin', {'pin': '5678'}, tok_go); check('.NET verifies the Go-changed PIN', js(b) == {'valid': True}, str(b))
    s, b, _ = req(GO, 'POST', f'/api/identity/children/{cid}/verify-pin', {'pin': 'anything'}, tok_go); check('child without pin is open', js(b) == {'valid': True})
    s, _, _ = req(GO, 'POST', f'/api/identity/children/{cid}/set-pin', {'newPin': '4321'}, tok_go); check('set child pin 204', s == 204)
    s, b, _ = req(NET, 'POST', f'/api/identity/children/{cid}/verify-pin', {'pin': '4321'}, tok_go); check('.NET verifies Go-set child PIN', js(b) == {'valid': True})
    s, b, _ = req(GO, 'POST', f'/api/identity/children/{cid}/verify-pin', {'pin': '1111'}, tok_go); check('wrong child pin false', js(b) == {'valid': False})
    a, _, _ = req(GO, 'POST', f'/api/identity/children/{cid}/verify-pin', {'pin': '4321'}, tok_net)
    check('child pin from another family 403', a == 403, str(a))
    a, b1, _ = req(GO, 'POST', f'/api/identity/children/{uuid.uuid4()}/verify-pin', {'pin': '1'}, tok_go)
    check('unknown child 404 with message', a == 404 and 'was not found' in js(b1)['error'])
    s, _, _ = req(GO, 'POST', f'/api/identity/children/{cid}/set-pin', {'newPin': None}, tok_go)
    a, b1, _ = req(GO, 'GET', f'/api/identity/families/{fam_go}/children', token=tok_go)
    check('clear child pin -> hasPin false', s == 204 and js(b1)[0]['hasPin'] is False)

    # ------------------------------------------------------------ profile change requests
    s, b, h = req(GO, 'POST', f'/api/identity/children/{cid}/profile-change-requests', {'newName': ' Yeni Ad ', 'newAvatarEmoji': '🐻'}, tok_go)
    pr = js(b); check('profile change 201', s == 201 and pr['status'] == 'pending' and pr['currentName'] == 'Test Uşaq' and pr['newName'] == 'Yeni Ad', f'{s} {b[:200]}')
    a, b1, _ = req(GO, 'POST', f'/api/identity/children/{cid}/profile-change-requests', {'newName': 'X', 'newAvatarEmoji': '🐻'}, tok_go)
    c, b2, _ = req(NET, 'POST', f'/api/identity/children/{cid}/profile-change-requests', {'newName': 'X', 'newAvatarEmoji': '🐻'}, tok_go)
    check('second pending request 409 parity', a == c == 409 and js(b1) == js(b2), f'{b1}/{b2}')
    a, b1, _ = req(GO, 'GET', f'/api/identity/children/{cid}/profile-change-requests/pending', token=tok_go)
    c, b2, _ = req(NET, 'GET', f'/api/identity/children/{cid}/profile-change-requests/pending', token=tok_go)
    p1, p2 = js(b1), js(b2)
    check('pending (child) parity', a == c == 200 and p1['id'] == p2['id'] and p1['newName'] == p2['newName'], f'{b1[:150]} / {b2[:150]}')
    a, b1, _ = req(GO, 'GET', f'/api/identity/families/{fam_go}/profile-change-requests/pending', token=tok_go)
    check('pending (family) list', a == 200 and len(js(b1)) == 1)
    s, _, _ = req(GO, 'POST', f"/api/identity/profile-change-requests/{pr['id']}/approve", None, tok_net); check('approve from another family 403', s == 403)
    s, _, _ = req(GO, 'POST', f"/api/identity/profile-change-requests/{pr['id']}/approve", None, tok_go); check('approve 204', s == 204)
    a, b1, _ = req(GO, 'POST', f"/api/identity/profile-change-requests/{pr['id']}/approve", None, tok_go)
    c, b2, _ = req(NET, 'POST', f"/api/identity/profile-change-requests/{pr['id']}/approve", None, tok_go)
    check('approve again 409 parity', a == c == 409 and js(b1) == js(b2), f'{b1}/{b2}')
    _, b1, _ = req(GO, 'GET', f'/api/identity/families/{fam_go}/children', token=tok_go)
    ch = js(b1)[0]; check('approval applied name+avatar', ch['name'] == 'Yeni Ad' and ch['avatarEmoji'] == '🐻', str(ch))
    s, _, _ = req(GO, 'GET', f'/api/identity/children/{cid}/profile-change-requests/pending', token=tok_go); check('nothing pending -> 204', s == 204)

    # ------------------------------------------------------------ password reset (no email sent: token inserted directly)
    s, _, _ = req(GO, 'POST', '/api/identity/forgot-password', {'email': f'nobody-{tag}@example.com'}); check('forgot unknown email 204', s == 204)
    a, b1, _ = req(GO, 'POST', '/api/identity/forgot-password', {'email': 'bad'}); c, b2, _ = req(NET, 'POST', '/api/identity/forgot-password', {'email': 'bad'})
    check('forgot bad email parity', a == c == 400 and js(b1) == js(b2))
    raw_token = b64(uuid.uuid4().bytes + uuid.uuid4().bytes)
    cur.execute("INSERT INTO password_reset_tokens (id, parent_id, token_hash, expires_at, created_at) VALUES (%s,%s,%s, now() + interval '1 hour', now())",
                (str(uuid.uuid4()), go_acct['parentId'], hashlib.sha256(raw_token.encode()).hexdigest().upper()))
    s, _, _ = req(GO, 'POST', '/api/identity/reset-password', {'token': raw_token, 'newPassword': 'newsecret'}); check('reset with valid token 204', s == 204)
    a, b1, _ = req(GO, 'POST', '/api/identity/reset-password', {'token': raw_token, 'newPassword': 'newsecret'})
    c, b2, _ = req(NET, 'POST', '/api/identity/reset-password', {'token': raw_token, 'newPassword': 'newsecret'})
    check('reused token 400 parity', a == c == 400 and js(b1) == js(b2), f'{b1}/{b2}')
    s, _, _ = req(NET, 'POST', '/api/identity/login', {'email': em_go, 'password': 'newsecret'}); check('.NET login with Go-reset password', s == 200)

    # ------------------------------------------------------------ admin + partner
    for path in ['/api/admin/families', '/api/admin/families/deactivated']:
        a, _, _ = req(GO, 'GET', path, token=tok_go); check(f'{path} with family token 403', a == 403)
        a, b1, _ = req(GO, 'GET', path, token=ADMIN); c, b2, _ = req(NET, 'GET', path, token=ADMIN)
        g = {f['familyId']: f for f in js(b1)}; n = {f['familyId']: f for f in js(b2)}
        same = a == c == 200 and set(g) == set(n) and all(
            sorted(map(json.dumps, g[k]['children'])) == sorted(map(json.dumps, n[k]['children'])) and
            sorted(map(json.dumps, g[k]['parents'])) == sorted(map(json.dumps, n[k]['parents'])) for k in g)
        check(f'{path} same families+members as .NET', same, f'{a}/{c} {len(g)} vs {len(n)}')
    s, _, _ = req(GO, 'POST', f'/api/admin/families/{fam_net}/deactivate', None, ADMIN); check('deactivate 204', s == 204)
    s, _, _ = req(NET, 'POST', '/api/identity/login', {'email': em_net, 'password': 'secret1'}); check('deactivated parent cannot log in (.NET)', s == 401)
    s, _, _ = req(GO, 'POST', f'/api/admin/families/{fam_net}/deactivate', None, ADMIN); check('deactivate again 404', s == 404)
    _, b1, _ = req(GO, 'GET', '/api/admin/families/deactivated', token=ADMIN)
    d = [f for f in js(b1) if f['familyId'] == fam_net]; check('appears in deactivated with deactivatedAt', d and d[0]['deactivatedAt'])
    s, _, _ = req(GO, 'POST', f'/api/admin/families/{fam_net}/reactivate', None, ADMIN); check('reactivate 204', s == 204)
    s, _, _ = req(GO, 'POST', '/api/identity/login', {'email': em_net, 'password': 'secret1'}); check('reactivated parent logs in again', s == 200)
    s, _, _ = req(GO, 'PATCH', f"/api/admin/parents/{go_acct['parentId']}", {'fullName': ' Yenilənmiş Ad '}, ADMIN); check('admin edit parent 204', s == 204)
    a, b1, _ = req(GO, 'PATCH', f"/api/admin/parents/{go_acct['parentId']}", {'fullName': ' '}, ADMIN)
    c, b2, _ = req(NET, 'PATCH', f"/api/admin/parents/{go_acct['parentId']}", {'fullName': ' '}, ADMIN)
    check('admin edit parent blank parity', a == c == 400 and js(b1) == js(b2))
    s, _, _ = req(GO, 'PATCH', f'/api/admin/children/{cid}', {'name': 'Ad', 'city': 'Gəncə'}, ADMIN); check('admin edit child 204', s == 204)
    a, b1, _ = req(GO, 'PATCH', f'/api/admin/children/{uuid.uuid4()}', {'name': 'Ad', 'city': 'X'}, ADMIN)
    c, b2, _ = req(NET, 'PATCH', f'/api/admin/children/{uuid.uuid4()}', {'name': 'Ad', 'city': 'X'}, ADMIN)
    check('admin edit unknown child 404', a == c == 404)
    a, b1, _ = req(GO, 'POST', '/api/admin/login', {'email': 'admin@simart.az', 'password': 'definitely-wrong'})
    c, b2, _ = req(NET, 'POST', '/api/admin/login', {'email': 'admin@simart.az', 'password': 'definitely-wrong'})
    check('admin login wrong password parity', a == c == 401 and js(b1) == js(b2))
    a, b1, _ = req(GO, 'POST', '/api/partners/login', {'email': 'libra@partners.simart.az', 'password': 'Partner_Demo_2026!'})
    c, b2, _ = req(NET, 'POST', '/api/partners/login', {'email': 'libra@partners.simart.az', 'password': 'Partner_Demo_2026!'})
    pg, pn = js(b1), js(b2)
    check('partner login (demo account) parity', a == c == 200 and pg['partnerId'] == pn['partnerId'] and set(pg) == set(pn), f'{a}/{c}')
    a, b1, _ = req(GO, 'POST', '/api/partners/login', {'email': 'libra@partners.simart.az', 'password': 'x'})
    c, b2, _ = req(NET, 'POST', '/api/partners/login', {'email': 'libra@partners.simart.az', 'password': 'x'})
    check('partner wrong password: bare 401 both', a == c == 401 and b1 == b2 == b'', f'{b1}/{b2}')
    s, _, _ = req(NET, 'GET', '/api/partners/vouchers/NOPE', token=pg['token'])
    check('.NET accepts Go-issued partner token', s in (404, 200), str(s))

    # ------------------------------------------------------------ site: books
    a, b1, _ = req(GO, 'GET', '/api/books'); c, b2, _ = req(NET, 'GET', '/api/books')
    gb, nb = js(b1), js(b2)
    norm = lambda L: [dict(x, priceAzn=round(float(x['priceAzn']), 2)) for x in L]
    check('GET /api/books identical (price formatting aside)', a == c == 200 and norm(gb) == norm(nb),
          f'{len(gb)} vs {len(nb)}; first diff keys: ' + str([k for k in (gb[0] if gb else {}) if gb and nb and gb[0].get(k) != nb[0].get(k)]))
    img = gb[0]['coverImageId']
    a, b1, h1 = req(GO, 'GET', f'/api/books/images/{img}'); c, b2, h2 = req(NET, 'GET', f'/api/books/images/{img}')
    check('image bytes + headers match', a == c == 200 and b1 == b2 and h1.get('Content-Type') == h2.get('Content-Type')
          and h1.get('Cache-Control') == h2.get('Cache-Control') and h1.get('X-Content-Type-Options') == 'nosniff')
    a, _, _ = req(GO, 'GET', '/api/books/deleted', token=tok_go); check('deleted books with family token 403', a == 403)
    a, b1, _ = req(GO, 'GET', '/api/books/deleted', token=ADMIN); c, b2, _ = req(NET, 'GET', '/api/books/deleted', token=ADMIN)
    check('deleted books parity', a == c == 200 and norm(js(b1)) == norm(js(b2)))

    png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
    boundary = 'XBOUNDARYX'
    mp = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="t.png"\r\nContent-Type: image/png\r\n\r\n').encode() + png + f'\r\n--{boundary}--\r\n'.encode()
    s, b, _ = req(GO, 'POST', '/api/books/images', token=ADMIN, raw=mp, headers={'Content-Type': f'multipart/form-data; boundary={boundary}'})
    new_img = js(b)['id']; created_images.append(new_img); check('upload png 201', s == 201)
    s, b, h = req(NET, 'GET', f'/api/books/images/{new_img}'); check('.NET serves the Go-uploaded image', s == 200 and b == png and h.get('Content-Type') == 'image/png')
    svg = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.svg"\r\nContent-Type: image/png\r\n\r\n<svg></svg>\r\n--{boundary}--\r\n').encode()
    a, b1, _ = req(GO, 'POST', '/api/books/images', token=ADMIN, raw=svg, headers={'Content-Type': f'multipart/form-data; boundary={boundary}'})
    c, b2, _ = req(NET, 'POST', '/api/books/images', token=ADMIN, raw=svg, headers={'Content-Type': f'multipart/form-data; boundary={boundary}'})
    check('upload svg rejected parity', a == c == 400 and js(b1) == js(b2), f'{b1}/{b2}')

    book = {'title': f'Test Kitab {tag}', 'category': 'Test', 'ageRange': '6 – 10', 'pageCount': 10, 'priceAzn': 9.995,
            'about': 'Haqqında', 'quote': 'Sitat', 'isbn': ' ', 'showQuote': False, 'showBarcode': True, 'backScene': 'sea',
            'authors': [{'name': 'Müəllif Bir', 'bio': 'Bio', 'gender': 'female', 'photoImageId': new_img},
                        {'name': '', 'bio': '', 'gender': 'male', 'photoImageId': None},
                        {'name': 'Müəllif İki', 'bio': '', 'gender': 'male', 'photoImageId': None}],
            'coverImageId': img, 'backCoverImageId': None,
            'storeLinks': [{'name': 'Libraff', 'url': 'https://example.com/a'}, {'name': '', 'url': ''}]}
    s, b, h = req(GO, 'POST', '/api/books', book, ADMIN)
    nbk = js(b); created_books.append(nbk['id'])
    check('create book 201', s == 201 and h.get('Location') == f"/api/books/{nbk['id']}", f'{s} {b[:200]}')
    check('create normalised (empty rows dropped, isbn null, price rounded)',
          len(nbk['authors']) == 2 and len(nbk['storeLinks']) == 1 and nbk['isbn'] is None and abs(nbk['priceAzn'] - 10.0) < 1e-9
          and nbk['showQuote'] is False and nbk['sortOrder'] == max(x['sortOrder'] for x in gb) + 1, str(nbk)[:300])
    _, b2, _ = req(NET, 'GET', '/api/books'); nlist = [x for x in js(b2) if x['id'] == nbk['id']]
    check('.NET sees the Go-created book identically', nlist and norm(nlist) == norm([nbk]), str(nlist)[:200])
    cur.execute('SELECT author_name, author_gender FROM books WHERE id = %s', (nbk['id'],))
    check('legacy author columns mirror author #1', cur.fetchone() == ('Müəllif Bir', 'female'))
    for label, mutate in [('no title', lambda x: x.update(title=' ')), ('bad scene', lambda x: x.update(backScene='moon')),
                          ('2nd author no name', lambda x: x.update(authors=[book['authors'][0], {'name': '', 'bio': 'b', 'gender': 'male'}])),
                          ('bad link', lambda x: x.update(storeLinks=[{'name': 'L', 'url': 'ftp://x'}])),
                          ('missing image', lambda x: x.update(coverImageId=str(uuid.uuid4())))]:
        body = json.loads(json.dumps(book)); mutate(body)
        a, b1, _ = req(GO, 'POST', '/api/books', body, ADMIN); c, b2, _ = req(NET, 'POST', '/api/books', body, ADMIN)
        e1, e2 = js(b1), js(b2)
        if label == 'missing image': ok = a == c == 400 and e1['error'].startswith('Şəkil') and e2['error'].startswith('Şəkil')
        else: ok = a == c == 400 and e1 == e2
        check(f'create book {label}: same 400', ok, f'{e1} / {e2}')
    upd = dict(book, title=f'Test Kitab {tag} (yeni)', authors=[book['authors'][2]], storeLinks=[])
    s, b, _ = req(GO, 'PUT', f"/api/books/{nbk['id']}", upd, ADMIN); ub = js(b)
    check('update book 200 replaces authors+links', s == 200 and ub['title'].endswith('(yeni)') and len(ub['authors']) == 1 and ub['storeLinks'] == [], str(ub)[:200])
    a, _, _ = req(GO, 'PUT', f'/api/books/{uuid.uuid4()}', {'title': ''}, ADMIN); c, _, _ = req(NET, 'PUT', f'/api/books/{uuid.uuid4()}', {'title': ''}, ADMIN)
    check('update unknown book 404 (before validation)', a == c == 404, f'{a}/{c}')
    _, b1, _ = req(GO, 'GET', '/api/books'); order = [x['id'] for x in js(b1)]
    a, b1, _ = req(GO, 'PUT', '/api/books/order', {'ids': order[:-1]}, ADMIN); c, b2, _ = req(NET, 'PUT', '/api/books/order', {'ids': order[:-1]}, ADMIN)
    check('reorder stale list parity', a == c == 400 and js(b1) == js(b2))
    s, _, _ = req(GO, 'PUT', '/api/books/order', {'ids': [order[-1]] + order[:-1]}, ADMIN)
    _, b1, _ = req(NET, 'GET', '/api/books'); check('reorder applied (seen by .NET)', s == 204 and js(b1)[0]['id'] == nbk['id'])
    s, _, _ = req(GO, 'PUT', '/api/books/order', {'ids': order}, ADMIN); check('reorder restored', s == 204)
    s, _, _ = req(GO, 'DELETE', f"/api/books/{nbk['id']}", None, ADMIN); check('soft delete 204', s == 204)
    _, b1, _ = req(NET, 'GET', '/api/books/deleted', token=ADMIN); check('deleted list has it (.NET)', any(x['id'] == nbk['id'] for x in js(b1)))
    s, _, _ = req(GO, 'DELETE', f"/api/books/{nbk['id']}", None, ADMIN); check('delete again 404', s == 404)
    s, _, _ = req(GO, 'POST', f"/api/books/{nbk['id']}/restore", None, ADMIN); check('restore 204', s == 204)
    _, b1, _ = req(GO, 'GET', '/api/books'); check('restored at the end', js(b1)[-1]['id'] == nbk['id'])
    s, _, _ = req(GO, 'POST', f"/api/books/{nbk['id']}/restore", None, ADMIN); check('restore again 404', s == 404)
    _, b1, _ = req(GO, 'GET', '/api/books'); req(GO, 'PUT', '/api/books/order', {'ids': [x for x in order]  + []}, ADMIN)

    # ------------------------------------------------------------ site: contact
    msg = {'fullName': 'Test Göndərən', 'email': f'c-{tag}@example.com', 'topic': 'general', 'message': 'Bu bir test mesajıdır.', 'website': ''}
    s, _, _ = req(GO, 'POST', '/api/contact/messages', msg); check('contact message 204', s == 204)
    s, _, _ = req(GO, 'POST', '/api/contact/messages', dict(msg, website='http://bot', email=f'bot-{tag}@example.com')); check('honeypot 204', s == 204)
    a, b1, _ = req(GO, 'POST', '/api/contact/messages', dict(msg, topic='spam')); c, b2, _ = req(NET, 'POST', '/api/contact/messages', dict(msg, topic='spam'))
    check('contact invalid topic parity', a == c == 400 and js(b1) == js(b2), f'{b1}/{b2}')
    a, b1, _ = req(GO, 'GET', '/api/admin/contact-messages', token=ADMIN); c, b2, _ = req(NET, 'GET', '/api/admin/contact-messages', token=ADMIN)
    gm = [m for m in js(b1) if m['email'] == f'c-{tag}@example.com']
    check('contact inbox parity (same ids, Go message present, honeypot dropped)', a == c == 200 and [m['id'] for m in js(b1)] == [m['id'] for m in js(b2)]
          and len(gm) == 1 and not any(m['email'] == f'bot-{tag}@example.com' for m in js(b1)))
    s, _, _ = req(GO, 'POST', f"/api/admin/contact-messages/{gm[0]['id']}/read", None, ADMIN); check('mark read 204', s == 204)
    s, _, _ = req(GO, 'POST', f'/api/admin/contact-messages/{uuid.uuid4()}/read', None, ADMIN); check('mark unknown 404', s == 404)
    codes = [req(GO, 'POST', '/api/contact/messages', dict(msg, topic='x'))[0] for _ in range(5)]
    check('contact rate limit: 429 after 5 per window', codes[-1] == 429 and 429 in codes, str(codes))

finally:
    # ------------------------------------------------------------ cleanup: hard-delete everything created
    for bid in created_books:
        cur.execute('DELETE FROM book_authors WHERE book_id = %s', (bid,))
        cur.execute('DELETE FROM book_store_links WHERE book_id = %s', (bid,))
        cur.execute('DELETE FROM books WHERE id = %s', (bid,))
    for iid in created_images:
        cur.execute('DELETE FROM book_images WHERE id = %s', (iid,))
    cur.execute("DELETE FROM contact_messages WHERE email LIKE %s", (f'%-{tag}@example.com',))
    for fid in created_families:
        cur.execute('SELECT id FROM children WHERE family_id = %s', (fid,)); kids = [r[0] for r in cur.fetchall()]
        cur.execute('SELECT id FROM parents WHERE family_id = %s', (fid,)); pars = [r[0] for r in cur.fetchall()]
        for k in kids: cur.execute('DELETE FROM child_profile_change_requests WHERE child_id = %s', (k,))
        for p_ in pars: cur.execute('DELETE FROM password_reset_tokens WHERE parent_id = %s', (p_,))
        cur.execute('DELETE FROM children WHERE family_id = %s', (fid,))
        cur.execute('DELETE FROM parents WHERE family_id = %s', (fid,))
        cur.execute('DELETE FROM families WHERE id = %s', (fid,))
    print(f'cleanup: {len(created_families)} families, {len(created_books)} books, {len(created_images)} images, test messages removed')

passed = sum(1 for r in results if r[0]); print(f'\n{passed}/{len(results)} checks passed')
sys.exit(0 if passed == len(results) else 1)
