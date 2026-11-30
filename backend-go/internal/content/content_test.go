package content

import "testing"

func TestParseISODuration(t *testing.T) {
	cases := map[string]int{
		"PT9S": 9, "PT42M19S": 2539, "PT1H16M8S": 4568, "P1DT2S": 86402, "PT1H": 3600, "P0D": 0, "garbage": 0,
	}
	for in, want := range cases {
		if got := parseISODuration(in); got != want {
			t.Errorf("parseISODuration(%q) = %d, want %d", in, got, want)
		}
	}
}

func TestDurationRoundTrip(t *testing.T) {
	// Same display format as .NET's DurationFormat.
	cases := map[int]string{0: "0:00", 9: "0:09", 2539: "42:19", 4568: "1:16:08", 3600: "1:00:00"}
	for secs, want := range cases {
		if got := formatDuration(secs); got != want {
			t.Errorf("formatDuration(%d) = %q, want %q", secs, got, want)
		}
		back, err := parseDuration(want)
		if err != nil || back != secs {
			t.Errorf("parseDuration(%q) = %d, %v; want %d", want, back, err, secs)
		}
	}
	for _, bad := range []string{"", "1:xx", "a"} {
		if _, err := parseDuration(bad); err == nil {
			t.Errorf("parseDuration(%q) should fail", bad)
		}
	}
}
