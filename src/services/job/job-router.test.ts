import { describe, expect, it, beforeEach, jest } from "@jest/globals";
import { StatusCode } from "status-code-enum";
import Models from "../../common/models";
import {
    delAsAdmin,
    delAsAttendee,
    get,
    getAsAdmin,
    getAsAttendee,
    postAsAdmin,
    postAsAttendee,
    putAsAdmin,
} from "../../common/testTools";

const TEST_POSTING = {
    companyName: "Example Corp",
    logoUrl: "https://example.com/logo.png",
    jobTitle: "Software Engineer Intern",
    jobDescription: "Build products with our engineering team.",
    applicationUrl: "https://example.com/careers/intern",
};

beforeEach(async () => {
    await Models.JobPosting.deleteMany({});
});

describe("GET /job/", () => {
    it("is public and sorts postings by company and title", async () => {
        await Models.JobPosting.create({ ...TEST_POSTING, companyName: "Zeta", jobTitle: "Analyst" });
        await Models.JobPosting.create({ ...TEST_POSTING, companyName: "Alpha", jobTitle: "Engineer" });
        await Models.JobPosting.create({ ...TEST_POSTING, companyName: "Alpha", jobTitle: "Designer" });

        const response = await getAsAttendee("/job/").expect(StatusCode.SuccessOK);
        expect(
            JSON.parse(response.text).map((posting: { companyName: string; jobTitle: string }) => [
                posting.companyName,
                posting.jobTitle,
            ]),
        ).toEqual([
            ["Alpha", "Designer"],
            ["Alpha", "Engineer"],
            ["Zeta", "Analyst"],
        ]);
    });
});

describe("job posting expiry", () => {
    it("hides a posting at Central midnight and keeps it available to admins", async () => {
        const created = await postAsAdmin("/job/")
            .send({ ...TEST_POSTING, expiresOn: "2030-07-14" })
            .expect(StatusCode.SuccessCreated);
        const posting = JSON.parse(created.text);
        expect(posting.expiresOn).toBe("2030-07-14");

        const now = jest.spyOn(Date, "now").mockReturnValue(Date.parse("2030-07-15T04:59:59.999Z"));
        expect((await get("/job/").expect(StatusCode.SuccessOK)).body).toEqual([posting]);
        now.mockReturnValue(Date.parse("2030-07-15T05:00:00.000Z"));
        expect((await get("/job/").expect(StatusCode.SuccessOK)).body).toEqual([]);
        now.mockRestore();

        await get("/job/admin/").expect(StatusCode.ClientErrorUnauthorized);
        await getAsAttendee("/job/admin/").expect(StatusCode.ClientErrorForbidden);
        expect((await getAsAdmin("/job/admin/").expect(StatusCode.SuccessOK)).body).toEqual([posting]);

        const url = `/job/${posting._id}/`;
        const revised = await putAsAdmin(url)
            .send({ ...TEST_POSTING, jobTitle: "Revised" })
            .expect(StatusCode.SuccessOK);
        expect(revised.body.expiresOn).toBe("2030-07-14");
        const cleared = await putAsAdmin(url)
            .send({ ...TEST_POSTING, expiresOn: null })
            .expect(StatusCode.SuccessOK);
        expect(cleared.body.expiresOn).toBeNull();
        expect((await get("/job/").expect(StatusCode.SuccessOK)).body).toEqual([cleared.body]);
    });

    it("rejects an invalid calendar date", async () => {
        await postAsAdmin("/job/")
            .send({ ...TEST_POSTING, expiresOn: "2030-02-29" })
            .expect(StatusCode.ClientErrorBadRequest);
        expect(await Models.JobPosting.countDocuments()).toBe(0);
    });
});

describe("job posting administration", () => {
    it("only permits admins to create postings", async () => {
        await postAsAttendee("/job/").send(TEST_POSTING).expect(StatusCode.ClientErrorForbidden);
        const response = await postAsAdmin("/job/").send(TEST_POSTING).expect(StatusCode.SuccessCreated);
        expect(JSON.parse(response.text)).toMatchObject(TEST_POSTING);
        expect(JSON.parse(response.text)).toHaveProperty("_id");
    });

    it("validates required text and URL fields", async () => {
        await postAsAdmin("/job/")
            .send({ ...TEST_POSTING, companyName: " ", logoUrl: "not-a-url" })
            .expect(StatusCode.ClientErrorBadRequest);
    });

    it("updates an existing posting and returns not found for a missing posting", async () => {
        const posting = await Models.JobPosting.create(TEST_POSTING);
        await putAsAdmin(`/job/${posting._id.toString()}/`)
            .send({ ...TEST_POSTING, jobTitle: "New Title" })
            .expect(StatusCode.SuccessOK)
            .expect((response) => expect(JSON.parse(response.text)).toMatchObject({ jobTitle: "New Title" }));

        await putAsAdmin("/job/65f0d1d7f6201f6a63dbf53f/").send(TEST_POSTING).expect(StatusCode.ClientErrorNotFound);
    });

    it("only permits admins to delete and returns not found when absent", async () => {
        const posting = await Models.JobPosting.create(TEST_POSTING);
        await delAsAttendee(`/job/${posting._id.toString()}/`).expect(StatusCode.ClientErrorForbidden);
        await delAsAdmin(`/job/${posting._id.toString()}/`).expect(StatusCode.SuccessOK);
        await delAsAdmin(`/job/${posting._id.toString()}/`).expect(StatusCode.ClientErrorNotFound);
    });
});
