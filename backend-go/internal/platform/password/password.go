// Package password hashes and verifies passwords and PINs in the exact format
// ASP.NET Core Identity's PasswordHasher<T> uses, so hashes written by the
// .NET backend verify here and hashes written here verify there. Both
// backends share one database during the migration.
//
// Format v3 (what .NET 7+ writes):
//
//	0x01 | prf (uint32 BE) | iterations (uint32 BE) | salt length (uint32 BE) | salt | subkey
//
// prf: 0 = HMAC-SHA1, 1 = HMAC-SHA256, 2 = HMAC-SHA512.
// Format v2 (ASP.NET Identity 2): 0x00 | 16-byte salt | 32-byte subkey,
// PBKDF2-HMAC-SHA1 with 1000 iterations. Verified for completeness only.
package password

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"hash"
)

// The parameters .NET's PasswordHasher uses by default (v3, .NET 7+).
const (
	iterations = 100_000
	saltSize   = 16
	subkeySize = 32
	prfSHA512  = 2
)

// Hash returns a base64 v3 hash of plain.
func Hash(plain string) (string, error) {
	salt := make([]byte, saltSize)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	subkey, err := pbkdf2.Key(sha512.New, plain, salt, iterations, subkeySize)
	if err != nil {
		return "", err
	}
	out := make([]byte, 13+saltSize+subkeySize)
	out[0] = 0x01
	binary.BigEndian.PutUint32(out[1:], prfSHA512)
	binary.BigEndian.PutUint32(out[5:], iterations)
	binary.BigEndian.PutUint32(out[9:], saltSize)
	copy(out[13:], salt)
	copy(out[13+saltSize:], subkey)
	return base64.StdEncoding.EncodeToString(out), nil
}

// Verify reports whether plain matches hashed. Malformed hashes never match.
func Verify(hashed, plain string) bool {
	raw, err := base64.StdEncoding.DecodeString(hashed)
	if err != nil || len(raw) == 0 {
		return false
	}
	switch raw[0] {
	case 0x00:
		return verifyV2(raw, plain)
	case 0x01:
		return verifyV3(raw, plain)
	default:
		return false
	}
}

func verifyV2(raw []byte, plain string) bool {
	const salt, sub = 16, 32
	if len(raw) != 1+salt+sub {
		return false
	}
	got, err := pbkdf2.Key(sha1.New, plain, raw[1:1+salt], 1000, sub)
	return err == nil && subtle.ConstantTimeCompare(got, raw[1+salt:]) == 1
}

func verifyV3(raw []byte, plain string) bool {
	if len(raw) < 13 {
		return false
	}
	var prf func() hash.Hash
	switch binary.BigEndian.Uint32(raw[1:]) {
	case 0:
		prf = sha1.New
	case 1:
		prf = sha256.New
	case 2:
		prf = sha512.New
	default:
		return false
	}
	iter := int(binary.BigEndian.Uint32(raw[5:]))
	saltLen := int(binary.BigEndian.Uint32(raw[9:]))
	if iter <= 0 || saltLen < 16 || len(raw) < 13+saltLen+16 {
		return false
	}
	salt := raw[13 : 13+saltLen]
	expected := raw[13+saltLen:]
	got, err := pbkdf2.Key(prf, plain, salt, iter, len(expected))
	return err == nil && subtle.ConstantTimeCompare(got, expected) == 1
}
