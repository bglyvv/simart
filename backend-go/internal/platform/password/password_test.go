package password

import (
	"encoding/base64"
	"testing"
)

// Produced by ASP.NET Core's PasswordHasher<T>.HashPassword("Test_Password_1!")
// (.NET 9, v3 format: HMAC-SHA512, 100,000 iterations).
const dotnetHash = "AQAAAAIAAYagAAAAEJlVPZlr8g/cUio5j7ia2cr3Qwxqpy7eDfvbrvj/h4fwWRJfdkZ7EV8wObzNaSqrXg=="

func TestVerifiesDotNetHash(t *testing.T) {
	if !Verify(dotnetHash, "Test_Password_1!") {
		t.Fatal("a hash written by .NET must verify")
	}
	if Verify(dotnetHash, "test_password_1!") {
		t.Fatal("wrong password verified")
	}
}

func TestHashRoundTripAndFormat(t *testing.T) {
	h, err := Hash("1234")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := base64.StdEncoding.DecodeString(h)
	// Same header .NET writes: v3, PRF=SHA512 (2), 100,000 iterations, 16-byte salt.
	wantHeader := []byte{0x01, 0, 0, 0, 2, 0, 1, 0x86, 0xA0, 0, 0, 0, 16}
	if string(raw[:13]) != string(wantHeader) || len(raw) != 13+16+32 {
		t.Fatalf("unexpected layout % x", raw[:13])
	}
	if !Verify(h, "1234") || Verify(h, "1235") {
		t.Fatal("round trip failed")
	}
	if h2, _ := Hash("1234"); h2 == h {
		t.Fatal("salt must be random")
	}
}

func TestRejectsGarbage(t *testing.T) {
	for _, h := range []string{"", "not base64!", "AA==", base64.StdEncoding.EncodeToString([]byte{0x01, 0, 0})} {
		if Verify(h, "x") {
			t.Errorf("garbage hash %q verified", h)
		}
	}
}
