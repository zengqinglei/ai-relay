using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace AiRelay.Infrastructure.Persistence.Migrations.Identity
{
    /// <inheritdoc />
    public partial class AddEmailDerivedSignInMarkers : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "PasswordSetByEmailRecovery",
                schema: "airelay",
                table: "Users",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "LinkedByEmail",
                schema: "airelay",
                table: "ExternalLoginConnections",
                type: "boolean",
                nullable: false,
                defaultValue: false);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "PasswordSetByEmailRecovery",
                schema: "airelay",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "LinkedByEmail",
                schema: "airelay",
                table: "ExternalLoginConnections");
        }
    }
}
