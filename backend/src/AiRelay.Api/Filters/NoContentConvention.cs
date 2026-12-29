using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ApplicationModels;
using Microsoft.AspNetCore.Mvc.Filters;

namespace AiRelay.Api.Filters;

/// <summary>无返回对象的动作（<c>Task</c>、<c>ValueTask</c>、<c>void</c>）成功时答 204，与组件端点一致（api.md §2.2）。</summary>
/// <remarks>
/// 控制器照常写无泛型 <c>Task</c>，不引入 <c>NoContent()</c>：约定给这类动作登记 204 响应元数据（接口文档据此生成），
/// 并把成功时的 <see cref="EmptyResult"/> 换成 <see cref="NoContentResult"/>。动作自己改过状态码或已开始写响应时不动。
/// </remarks>
public sealed class NoContentConvention : IActionModelConvention
{
    public void Apply(ActionModel action)
    {
        var returnType = action.ActionMethod.ReturnType;
        if (returnType != typeof(void) && returnType != typeof(Task) && returnType != typeof(ValueTask))
        {
            return;
        }

        action.Filters.Add(new ProducesResponseTypeAttribute(StatusCodes.Status204NoContent));
        action.Filters.Add(new EmptyResultToNoContentFilter());
    }

    private sealed class EmptyResultToNoContentFilter : IResultFilter
    {
        public void OnResultExecuting(ResultExecutingContext context)
        {
            var response = context.HttpContext.Response;
            if (context.Result is EmptyResult && !response.HasStarted && response.StatusCode == StatusCodes.Status200OK)
            {
                context.Result = new NoContentResult();
            }
        }

        public void OnResultExecuted(ResultExecutedContext context)
        {
        }
    }
}
