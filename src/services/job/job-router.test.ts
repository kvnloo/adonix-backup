import { describe, expect, it, beforeEach, jest } from "@jest/globals";
import { StatusCode } from "status-code-enum";
import Models from "../../common/models";
import {
    delAsAdmin,
    delAsAttendee,
    get,
    getAsAdmin,
    getAsAttendee,
    getAsStaff,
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

        const response = await get("/job/").expect(StatusCode.SuccessOK);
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

    it("keeps jobs visible until midnight Illinois time, including after the daylight saving switch", async () => {
        await Models.JobPosting.create({ ...TEST_POSTING, jobTitle: "Expired", expiresOn: "2000-01-01" });
        await Models.JobPosting.create({ ...TEST_POSTING, jobTitle: "Ends today", expiresOn: "2027-03-14" });
        await Models.JobPosting.create({ ...TEST_POSTING, jobTitle: "Ends later", expiresOn: "2099-01-01" });
        await Models.JobPosting.create({ ...TEST_POSTING, jobTitle: "No expiry", expiresOn: null });

        const clock = jest.spyOn(Date, "now").mockReturnValue(Date.parse("2027-03-15T04:59:59.999Z"));
        try {
            const before = await get("/job/").expect(StatusCode.SuccessOK).expect("Cache-Control", "no-store");
            expect(before.body.map((posting: { jobTitle: string }) => posting.jobTitle)).toEqual([
                "Ends later",
                "Ends today",
                "No expiry",
            ]);

            clock.mockReturnValue(Date.parse("2027-03-15T05:00:00.000Z"));
            const after = await getAsAdmin("/job/").expect(StatusCode.SuccessOK);
            expect(after.body.map((posting: { jobTitle: string }) => posting.jobTitle)).toEqual(["Ends later", "No expiry"]);
        } finally {
            clock.mockRestore();
        }

        await get("/job/admin/").expect(StatusCode.ClientErrorUnauthorized);
        await getAsAttendee("/job/admin/").expect(StatusCode.ClientErrorForbidden);
        await getAsStaff("/job/admin/").expect(StatusCode.ClientErrorForbidden);
        const adminList = await getAsAdmin("/job/admin/").expect(StatusCode.SuccessOK).expect("Cache-Control", "no-store");
        expect(adminList.body).toEqual(
            expect.arrayContaining([expect.objectContaining({ jobTitle: "Expired", expiresOn: "2000-01-01" })]),
        );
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

    it("validates, preserves, and clears expiry through the admin endpoints", async () => {
        await postAsAdmin("/job/")
            .send({ ...TEST_POSTING, expiresOn: "2027-02-29" })
            .expect(StatusCode.ClientErrorBadRequest);

        const expiresOn = "2000-02-29";
        const created = await postAsAdmin("/job/")
            .send({ ...TEST_POSTING, expiresOn })
            .expect(StatusCode.SuccessCreated);
        expect(created.body.expiresOn).toBe(expiresOn);
        const url = `/job/${created.body._id}/`;
        await get("/job/").expect(StatusCode.SuccessOK, []);

        await putAsAdmin(url)
            .send(TEST_POSTING)
            .expect(StatusCode.SuccessOK)
            .expect((response) => expect(response.body.expiresOn).toBe(expiresOn));
        await putAsAdmin(url)
            .send({ ...TEST_POSTING, expiresOn: "2099-01-01T00:00:00Z" })
            .expect(StatusCode.ClientErrorBadRequest);
        await putAsAdmin(url)
            .send({ ...TEST_POSTING, expiresOn: null })
            .expect(StatusCode.SuccessOK)
            .expect((response) => expect(response.body.expiresOn).toBeNull());

        const active = await get("/job/").expect(StatusCode.SuccessOK);
        expect(active.body).toEqual([expect.objectContaining({ _id: created.body._id, expiresOn: null })]);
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
