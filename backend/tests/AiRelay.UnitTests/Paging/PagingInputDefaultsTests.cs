using AiRelay.Application.Users.Dtos;
using AiRelay.Application.Roles.Dtos;
using AiRelay.Application.OpenApplications.Dtos;

namespace AiRelay.UnitTests.Paging;

public sealed class PagingInputDefaultsTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("  ")]
    public void Empty_sorting_uses_the_business_dto_default(string? sorting)
    {
        Assert.Equal("CreationTime desc", new GetUserPagedInputDto { Sorting = sorting }.Sorting);
        Assert.Equal("Sort asc", new GetRolePagedInputDto { Sorting = sorting }.Sorting);
        Assert.Equal("CreationTime desc", new GetOpenApplicationPagedInputDto { Sorting = sorting }.Sorting);
    }

    [Fact]
    public void Omitted_sorting_and_explicit_multi_key_sorting_are_preserved()
    {
        Assert.Equal("CreationTime desc", new GetUserPagedInputDto().Sorting);
        const string expression = "Username desc, Email asc";
        Assert.Equal(expression, new GetUserPagedInputDto { Sorting = expression }.Sorting);
    }
}
