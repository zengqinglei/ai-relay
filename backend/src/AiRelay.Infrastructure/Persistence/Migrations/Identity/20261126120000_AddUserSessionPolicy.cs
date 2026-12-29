using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace AiRelay.Infrastructure.Persistence.Migrations.Identity
{
    public partial class AddUserSessionPolicy : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "KeepSignedIn",
                schema: "airelay",
                table: "UserSessions",
                type: "boolean",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "AuthenticatedAt",
                schema: "airelay",
                table: "UserSessions",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.Sql("""
                UPDATE "airelay"."UserSessions"
                SET "AuthenticatedAt" = "CreationTime", "KeepSignedIn" = TRUE
                """);

            migrationBuilder.AlterColumn<bool>(
                name: "KeepSignedIn",
                schema: "airelay",
                table: "UserSessions",
                type: "boolean",
                nullable: false,
                oldClrType: typeof(bool),
                oldType: "boolean",
                oldNullable: true);

            migrationBuilder.AlterColumn<DateTime>(
                name: "AuthenticatedAt",
                schema: "airelay",
                table: "UserSessions",
                type: "timestamp with time zone",
                nullable: false,
                oldClrType: typeof(DateTime),
                oldType: "timestamp with time zone",
                oldNullable: true);
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "KeepSignedIn",
                schema: "airelay",
                table: "UserSessions");

            migrationBuilder.DropColumn(
                name: "AuthenticatedAt",
                schema: "airelay",
                table: "UserSessions");
        }
    }
}
