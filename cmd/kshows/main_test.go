package main

import "testing"

func TestDefaultListen(t *testing.T) {
	if got := defaultListen(true); got != ":8080" {
		t.Errorf("in-cluster default = %q, want :8080 (the Service must reach the pod)", got)
	}
	if got := defaultListen(false); got != "127.0.0.1:8080" {
		t.Errorf("local default = %q, want loopback only", got)
	}
}
