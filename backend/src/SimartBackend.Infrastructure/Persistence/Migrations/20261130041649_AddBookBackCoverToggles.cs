using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace SimartBackend.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddBookBackCoverToggles : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Default true: existing books (and a backend still on the old code) keep
            // showing the quote and barcode exactly as before.
            migrationBuilder.AddColumn<bool>(
                name: "show_barcode",
                table: "books",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<bool>(
                name: "show_quote",
                table: "books",
                type: "boolean",
                nullable: false,
                defaultValue: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "show_barcode",
                table: "books");

            migrationBuilder.DropColumn(
                name: "show_quote",
                table: "books");
        }
    }
}
