package compose

import (
	"reflect"
	"testing"
)

func TestPlainLines(t *testing.T) {
	tests := []struct {
		name, in string
		want     []string
	}{
		{"download with total", `{"id":"c23b4f8cf279","parent_id":"Image nginx","status":"Working","text":"Downloading","details":"1.049MB","current":1048576,"total":11607291,"percent":9}`, []string{" c23b4f8cf279 Downloading 1.0MB/11.6MB"}},
		{"layer waiting", `{"id":"c23b4f8cf279","status":"Working","text":"Pulling fs layer","details":"0B"}`, []string{" c23b4f8cf279 Pulling fs layer"}},
		{"container", `{"id":"Container t1-a-1","status":"Done","text":"Started"}`, []string{" Container t1-a-1 Started"}},
		{"image error keeps the reason", `{"id":"Image x:1","status":"Error","text":"Error","details":"pull access denied"}`, []string{" Image x:1 Error pull access denied"}},
		{"final error", `{"error":true,"message":"first\nsecond"}`, []string{"first", "second"}},
		{"plain text", "no configuration file provided: not found", []string{"no configuration file provided: not found"}},
		{"other JSON", `{"hello":"world"}`, []string{`{"hello":"world"}`}},
		{"broken JSON", `{"id":`, []string{`{"id":`}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := plainLines(tt.in); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
}
