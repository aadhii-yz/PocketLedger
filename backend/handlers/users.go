package handlers

import (
	"github.com/pocketbase/pocketbase"
	"github.com/pocketbase/pocketbase/core"
)

// ListUsers returns all users with full details (including email).
// PocketBase's built-in users API hides the email field from non-superuser
// requests for other users' records. This handler bypasses that by reading
// directly from the database using the internal admin context.
func ListUsers(app *pocketbase.PocketBase) func(e *core.RequestEvent) error {
	return func(e *core.RequestEvent) error {
		records, err := app.FindRecordsByFilter(
			"users",
			"1=1",
			"-created",
			0,
			0,
		)
		if err != nil {
			return e.String(500, "Failed to fetch users")
		}

		type userResponse struct {
			Id            string `json:"id"`
			Email         string `json:"email"`
			Role          string `json:"role"`
			Name          string `json:"name"`
			AssignedShop  string `json:"assigned_shop"`
			Verified      bool   `json:"verified"`
			Created       string `json:"created"`
			LastResetSent string `json:"lastResetSent"`
		}

		users := make([]userResponse, 0, len(records))
		for _, r := range records {
			u := userResponse{
				Id:           r.Id,
				Email:        r.GetString("email"),
				Role:         r.GetString("role"),
				Name:         r.GetString("name"),
				AssignedShop: r.GetString("assigned_shop"),
				Verified:     r.GetBool("verified"),
				Created:      r.GetString("created"),
			}
			users = append(users, u)
		}

		return e.JSON(200, users)
	}
}
