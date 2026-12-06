// Package users defines the KoreChat user model and role system.
package users

import (
	"errors"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// Role controls what a user can do in the application.
type Role string

const (
	RoleAdmin Role = "admin" // full access including user management
	RoleUser  Role = "user"  // normal user: manage own networks/settings
)

// Where an account's password is kept.
const (
	SourceLocal = "local" // a password hash stored here
	SourceLDAP  = "ldap"  // checked by the directory at each sign-in; none stored
)

// User is a KoreChat application account.
type User struct {
	ID               string    `json:"id"`
	Username         string    `json:"username"`
	PasswordHash     string    `json:"-"` // never serialised to JSON
	DisplayName      string    `json:"display_name"`
	AvatarURL        string    `json:"avatar_url"`
	Theme            string    `json:"theme"`
	SidebarCollapsed     string    `json:"sidebar_collapsed"`      // JSON-encoded map[string]bool
	SidebarNetworkOrder  string    `json:"sidebar_network_order"`  // JSON-encoded []string of net IDs
	SidebarStarred       string    `json:"sidebar_starred"`        // JSON-encoded map[netId][]string
	SidebarMuted         string    `json:"sidebar_muted"`          // JSON-encoded map[netId][]string
	SidebarIgnored       string    `json:"sidebar_ignored"`        // JSON-encoded []string of ignored nicks
	DefaultChannels      string    `json:"default_channels"`       // JSON-encoded map[netId]chanName
	Role             Role      `json:"role"`
	AuthSource       string    `json:"auth_source"` // SourceLocal or SourceLDAP
	CreatedAt        time.Time `json:"created_at"`
	UpdatedAt        time.Time `json:"updated_at"`

	// Filled in for the admin list only.
	DisabledAt         *time.Time `json:"disabled_at,omitempty"`          // switched off
	DirectoryCheckedAt *time.Time `json:"directory_checked_at,omitempty"` // last confirmed by the directory
}

// SetPassword hashes and stores a plaintext password.
func (u *User) SetPassword(plain string) error {
	if len(plain) < 8 {
		return errors.New("password must be at least 8 characters")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(plain), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	u.PasswordHash = string(hash)
	return nil
}

// CheckPassword returns true if the plaintext matches the stored hash.
func (u *User) CheckPassword(plain string) bool {
	return bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(plain)) == nil
}

// FromDirectory reports whether the directory checks this account's password.
func (u *User) FromDirectory() bool { return u.AuthSource == SourceLDAP }

// IsAdmin returns true for admin-role users.
func (u *User) IsAdmin() bool {
	return u.Role == RoleAdmin
}

// Safe returns a copy with the password hash cleared — safe to send to clients.
func (u *User) Safe() *User {
	cp := *u
	cp.PasswordHash = ""
	return &cp
}
