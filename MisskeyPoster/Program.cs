using System.Text.Json.Serialization;
using System.Net;
using Microsoft.AspNetCore.Http.HttpResults;
using Misharp.Controls;
using Misharp.Models;
using MisskeyPoster;

var builder = WebApplication.CreateBuilder(args);

builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.TypeInfoResolverChain.Insert(0, AppJsonSerializerContext.Default);
});

builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen();

var app = builder.Build();

if (app.Environment.IsDevelopment())
{
    app.UseSwagger();
    app.UseSwaggerUI();
}

var miApi = app.MapGroup("/");

var misskeyHost = Environment.GetEnvironmentVariable("MISSKEY_HOST") ?? "misskey.io";

var sensitiveKeywords = (Environment.GetEnvironmentVariable("SENSITIVE_KEYWORD") ?? "お清楚ふぉと")
    .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);

var httpClient = new HttpClient();
var postPictAsync = async Task<Results<Ok, BadRequest<string>, InternalServerError, NotFound>> (PictPost post) =>
{
    if (post.MediaUrl != null && post.MediaUrls != null)
        return TypedResults.BadRequest("Specify either mediaUrl or mediaUrls.");

    Uri[] urls = post.MediaUrls ?? (post.MediaUrl is null ? [] : [post.MediaUrl]);
    if (urls.Length is < 1 or > 10 || urls.Any(url =>
        url is not { IsAbsoluteUri: true } || url.Scheme is not ("http" or "https")))
        return TypedResults.BadRequest("Provide 1 to 10 HTTP(S) image URLs.");

    var mi = new Misharp.App(host: misskeyHost, token: post.I);
    post.Cw = sensitiveKeywords.FirstOrDefault(word => post.Text.Contains(word)) ?? post.Cw;

    var visibility = post.Cw != null
        ? NotesApi.NotesCreatePropertiesVisibilityEnum.Home
        : NotesApi.NotesCreatePropertiesVisibilityEnum.Public;
    var fileIds = new List<string>();
    try
    {
        foreach (var url in urls)
        {
            using var response = await httpClient.GetAsync(url, HttpCompletionOption.ResponseHeadersRead);
            if (response.StatusCode != HttpStatusCode.OK)
                return TypedResults.NotFound();

            var path = Path.Combine(Directory.GetCurrentDirectory(), Path.GetRandomFileName());
            await using var image = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite,
                FileShare.None, 81920, FileOptions.Asynchronous | FileOptions.DeleteOnClose);
            await response.Content.CopyToAsync(image);
            image.Position = 0;
            var file = (await mi.DriveApi.FilesApi.Create(file: image, name: Path.GetFileName(url.AbsolutePath),
                isSensitive: post.Cw != null)).Result;
            fileIds.Add(file.Id);
        }
        await Task.Delay(5000);
        await mi.NotesApi.Create(text: post.Text, cw: post.Cw, fileIds: fileIds, visibility: visibility);
        return TypedResults.Ok();
    }
    catch (Exception ex)
    {
        Console.WriteLine($"Error: {ex.Message}");
        return TypedResults.InternalServerError();
    }
};

miApi.MapGet("/", () => "Hello, World!");
miApi.MapPost("/postText", async Task<Results<Ok, InternalServerError>> (TextPost post) => {
    var visibility = post.Cw is not null
        ? NotesApi.NotesCreatePropertiesVisibilityEnum.Home
        : NotesApi.NotesCreatePropertiesVisibilityEnum.Public;
    var mi = new Misharp.App(host: misskeyHost, token: post.I);
    try
    {
        var result = (await mi.NotesApi.Create(text: post.Text, cw: post.Cw, visibility: visibility)).Result;
        Console.WriteLine(result);
        return TypedResults.Ok();
    }
    catch (Exception ex)
    {
        Console.WriteLine($"Error: {ex.Message}");
        return TypedResults.InternalServerError();
    }
    
});
miApi.MapPost("/renote", async Task<Results<Ok, InternalServerError>> (Renote post) => {
    var mi = new Misharp.App(host: misskeyHost, token: post.I);
    try
    {
        var result = (await mi.NotesApi.Renotes(noteId: post.NoteId)).Result;
        Console.WriteLine(result);
        return TypedResults.Ok();
    }
    catch (Exception ex)
    {
        Console.WriteLine($"Error: {ex.Message}");
        return TypedResults.InternalServerError();
    }
});
miApi.MapPost("/fav", async Task<Results<Ok, InternalServerError>> (Fav post) => {
    var mi = new Misharp.App(host: misskeyHost, token: post.I);
    try
    {
        var result = await mi.NotesApi.ReactionsApi.Create(noteId: post.NoteId, reaction: post.Reaction = "❤️");
        Console.WriteLine(result);
        return TypedResults.Ok();
    }
    catch (Exception ex)
    {
        Console.WriteLine($"Error: {ex.Message}");
        return TypedResults.InternalServerError();
    }
});
miApi.MapPost("/postPict", async (PictPost post) => await postPictAsync(post));


app.Run();

[JsonSerializable(typeof(Misharp.Response<EmptyResponse>))]
internal partial class AppJsonSerializerContext : JsonSerializerContext
{
    
}